import fs from 'node:fs';
import path from 'node:path';
import {atomic,invalid,fault,endpoint} from './config.mjs';
import {rpc} from './bridge-client.mjs';
import {checkCancelled,remaining,outsideRequest} from './requests.mjs';

const compare='!reference !actual diff_path tolerance max_diff_ratio ignore_rects';
export const playCommands={
  'runtime.step_until':'!condition !frames kind instance',
  'runtime.profile':'frames hitch_ms limit samples watch report_path instance',
  'runtime.profile_start':'frames hitch_ms watch instance',
  'runtime.profile_mark':'!name instance',
  'runtime.profile_stop':'limit samples report_path instance',
  'runtime.profile_status':'instance',
  'runtime.wait':'!condition wait_ms instance',
  'runtime.assert':'!condition instance',
  'runtime.seed':'!seed instance',
  'runtime.snapshot':'!name targets instance',
  'runtime.restore':'!name reseed resume instance',
  'runtime.snapshots':'instance',
  'runtime.drop_snapshot':'!name instance',
  'runtime.record_start':'injected_only instance',
  'runtime.record_stop':'tape_path instance',
  'runtime.record_status':'instance',
  'runtime.replay':'tape tape_path reseed resume instance',
  'runtime.compare':compare+' instance',
  'editor.compare':compare,
  'runtime.test':'steps file report_path instance'
};

export const isObject=v=>v!==null && typeof v==='object' && !Array.isArray(v);
const numbers=(arr,lo,hi)=>arr.every(n=>Number.isSafeInteger(n)&&n>=lo&&n<=hi);
const text=v=>typeof v==='string'&&v.trim().length>0;
const requireOne=(args,keys)=>{
  if(keys.filter(k=>Object.hasOwn(args,k)).length!==1) invalid('Choose one of '+keys.join(', '));
};
function condition(c,depth=0,budget={remaining:128}) {
  if (!isObject(c)||depth>6||--budget.remaining<0)invalid('Invalid or too large condition');
  if(c.all!==undefined||c.any!==undefined) {
    requireOne(c,['all','any']);
    const list=c.all??c.any;
    if(Object.keys(c).length!==1||!Array.isArray(list)||!list.length||list.length>32)invalid('Expected all or any with 1-32 child conditions');
    list.forEach(x=>condition(x,depth+1,budget));
    return;
  }
  if(Object.keys(c).some(k=>!['path','metric','prop','op','value','component','tolerance'].includes(k))) invalid('Unknown condition field');
  for(const k of ['path','metric','prop','component']) if(k in c&&!text(c[k]))invalid('Expected string: '+k);
  if (c.op==='exists'||c.op==='missing') {
    if (!c.path||Object.keys(c).length!==2) invalid('Use path and op for existence checks');
    return;
  }
  requireOne(c,['prop','metric']);
  if (!['eq','ne','gt','gte','lt','lte','contains'].includes(c.op??'eq')||!Object.hasOwn(c,'value'))invalid('Expected an operator and value');
  if('tolerance' in c && (!Number.isFinite(c.tolerance)||c.tolerance<0))invalid('Invalid predicate tolerance');
}
export function validateTape(t) {
  if(!isObject(t) || t.format!==1 || !numbers([t.hz,t.ticks],1,1000000) || t.dropped ||
     !Array.isArray(t.events)||t.events.length>30000 || ('scene'in t&&typeof t.scene!=='string') ||
     (t.seed!=null&&!Number.isSafeInteger(t.seed)))invalid('Invalid or incomplete v1 input tape');
  if('coordinates'in t&&!['viewport','window'].includes(t.coordinates))invalid('Use viewport or window input coordinates');
  let prior=0;
  for(const e of t.events) {
    if(!isObject(e) || !numbers([e.tick],prior,t.ticks)||!['action','motion','button','key','joy_axis','joy_button','touch','drag'].includes(e.kind))invalid('Invalid event order or kind');
    prior=e.tick;
    for(const [k,v] of Object.entries(e)){
      if(['kind','action'].includes(k)) {if(!text(v))invalid('Invalid event name');}
      else if(['pressed','echo','double_click','double_tap','canceled','alt','shift','ctrl','meta'].includes(k)){if(typeof v!=='boolean')invalid('Expected boolean: '+k);}
      else if(!Number.isFinite(v)) invalid('Invalid event number: '+k);
    }
    if(!['motion','joy_axis','drag'].includes(e.kind)&&typeof e.pressed!=='boolean')invalid('Missing event pressed flag');
    if(e.kind==='action'&&!text(e.action))invalid('Missing action');
    if(e.kind==='key'&&!numbers([e.keycode],0,0x7fffffff))invalid('Invalid keycode');
    if(['touch','drag'].includes(e.kind)&&(!numbers([e.finger],0,31)||![e.x,e.y].every(Number.isFinite)))invalid('Invalid touch point');
    if('pressure'in e&&(e.pressure<0||e.pressure>1))invalid('Invalid pressure');
    if(['motion','drag'].includes(e.kind)&&![e.x,e.y,e.dx,e.dy].every(Number.isFinite))invalid('Invalid motion');
    if(e.kind==='button'&&(![e.x,e.y].every(Number.isFinite)||!numbers([e.button],1,9)))invalid('Invalid mouse button');
    if(e.kind==='joy_button'&&!numbers([e.button],0,127))invalid('Invalid gamepad button');
    if(e.kind==='joy_axis'&&(!numbers([e.axis],0,31)||!Number.isFinite(e.value)||Math.abs(e.value)>1))invalid('Invalid gamepad axis');
  }
}
function jsonFile(file) {
  try{
    if(fs.statSync(file).size>16*1024*1024)invalid('Input exceeds 16 MiB');
    return JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
  }catch(err){invalid('Invalid JSON file: '+err.message);}
}
function png(file) {
  if(!file.toLowerCase().endsWith('.png'))invalid('Expected PNG: '+file);
  const header=Buffer.alloc(24);
  let f;
  try {
    f=fs.openSync(file,'r');
    if(!fs.fstatSync(f).isFile() || fs.readSync(f,header,0,24,0)!==24 ||
       header.toString('hex',0,8)!=='89504e470d0a1a0a'||header.readUInt32BE(16)*header.readUInt32BE(20)>16777216)
      invalid('Expected PNG of at most 16 MP');
  }catch(err){invalid('Invalid PNG: '+file+' '+err.message);}
  finally{if(f!==undefined)fs.closeSync(f);}
}
function outputJSON(file) {
  if(!file.toLowerCase().endsWith('.json'))invalid('Expected a .json output path');
}
export function validatePlay(cmd,p) {
  if(p.report_path)outputJSON(p.report_path);
  if(cmd.startsWith('runtime.profile')){
    if((p.frames??0)>36000||(p.hitch_ms??1)<=0)invalid('Profile max is 36000 frames, hitch_ms must be positive');
    if(p.watch&&(p.watch.length>12||p.watch.some(w=>!isObject(w)||!text(w.path)||!text(w.prop)))) invalid('watch expects up to 12 {path, prop} entries');
  }
  if(p.condition!==undefined)condition(p.condition);
  if(p.targets!==undefined){
    if(!Array.isArray(p.targets)||!p.targets.length||p.targets.length>5000||
       p.targets.some(t=>!isObject(t)||!text(t.path)||!Array.isArray(t.props)||!t.props.length||!t.props.every(text)))invalid('Expected targets [{path,props:[...]}]');
  }
  if(cmd.endsWith('.compare')){
    if((p.tolerance??0)>255||(p.max_diff_ratio??0)<0||(p.max_diff_ratio??0)>1)invalid('Use tolerance 0–255 and max_diff_ratio 0–1');
    if(p.ignore_rects && (p.ignore_rects.length>64||p.ignore_rects.some(a=>!Array.isArray(a)||a.length!==4||!numbers(a,0,16777216))))invalid('Use [x,y,width,height] rectangles');
    const norm=f=>process.platform==='win32'?path.resolve(f).toLowerCase():path.resolve(f);
    if(p.diff_path&&(!p.diff_path.toLowerCase().endsWith('.png')||[p.actual,p.reference].some(f=>norm(f)===norm(p.diff_path))))invalid('Choose a separate PNG output for diff_path');
  }
  if(p.tape_path)outputJSON(p.tape_path);
  if(cmd==='runtime.replay'){
    requireOne(p,['tape_path','tape']);
    if(p.tape!==undefined)validateTape(p.tape);
  }
  if(cmd==='runtime.test'){
    if(p.idempotency_key)invalid('Use idempotency_key on individual steps, not the test runner');
    requireOne(p,['steps','file']);
    if(p.report_path)outputJSON(p.report_path);
  }
}
export function preparePlay(cmd,body) {
  if(cmd.endsWith('.compare')){
    for(const k of ['actual','reference','diff_path'])if(body[k])body[k]=path.resolve(body[k]);
    png(body.actual);png(body.reference);
  }
  if(cmd==='runtime.replay' && body.tape_path){
    body.tape=jsonFile(body.tape_path);
    validateTape(body.tape);
  }
  if(cmd.startsWith('runtime.profile') && body.report_path)body.samples=true;
  delete body.report_path;
  delete body.tape_path;
}
export function finishPlay(cmd,p,result) {
  if(cmd.startsWith('runtime.profile') && p.report_path) {
    const file=path.resolve(p.report_path);
    atomic(file,JSON.stringify(result)+'\n');
    if(!p.samples)delete result.samples;
    return {...result,report_path:file};
  }
  if(cmd==='runtime.record_stop' && p.tape_path) {
    const file=path.resolve(p.tape_path);
    if(!isObject(result.tape))throw fault('ENGINE_ERROR','Bridge did not return an input tape');
    atomic(file,JSON.stringify(result.tape)+'\n');
    const {tape,...summary}=result;
    return {...summary,tape_path:file};
  }
  return result;
}
const allowed=new Set(('status tree raycast contacts get_prop set_prop input ui_tree ui_click pause timescale step step_until seed snapshot snapshots restore drop_snapshot wait assert record_start record_stop record_status replay capture compare perf profile logs').split(' '));
export async function runScenario(p,execute,validate) {
  const rows=p.steps??jsonFile(p.file);
  if(!Array.isArray(rows)||rows.length<1||rows.length>128)invalid('A scenario needs 1–128 steps');
  if(p.file&&p.report_path&&path.resolve(p.report_path)===p.file)invalid('Do not overwrite the scenario file');
  const plan=rows.map(row=>{
    if(!isObject(row)||!allowed.has(row.op))invalid('Unsupported test step: '+row?.op);
    const {op,...args}=row;
    if(['project_path','godot','instance','timeout'].some(k=>k in args))invalid('Do not override scenario scope');
    const params={project_path:p.project_path,...(p.instance?{instance:p.instance}:{}),...args};
    validate('runtime.'+op,params);
    return {op,params};
  });
  const start=Date.now();
  const session=endpoint(p,'runtime');
  if(!session)throw fault('BRIDGE_UNREACHABLE','No live runtime for this scenario');
  const held=new Map();
  function updateHeld(params){
    for(const item of params.sequence??[params]){
      if(!item.action&&!item.key)continue;
      const key=item.action?'action':'key';
      const id=key+':'+item[key];
      if(item.mode==='press')held.set(id,{[key]:item[key],mode:'release'});
      else held.delete(id);
    }
  }
  const result={passed:true,instance:p.instance??'',steps:[],planned:plan.length};
  for(const {op,params} of plan){
    const at=Date.now();
    try{
      checkCancelled();
      if(endpoint(p,'runtime')?.token!==session.token)throw fault('CONFLICT','Runtime changed during this scenario');
      const timeout=remaining(start+p.timeout-Date.now());
      if(at>=start+p.timeout)throw fault('TIMEOUT','Scenario exceeded its deadline');
      const data=await execute('runtime.'+op,{...params,timeout});
      if(op==='input')updateHeld(params);
      const summary=JSON.stringify(data).length>32768 ? {truncated:true,count:data.count,path:data.path}:data;
      result.steps.push({op,passed:true,elapsed_ms:Date.now()-at,result:summary});
    }catch(err){
      result.steps.push({op,passed:false,elapsed_ms:Date.now()-at,errorCode:err.errorCode,message:err.message,details:err.details});
      result.passed=false;break;
    }
  }
  if(!result.passed&&held.size){
    result.cleanup={held:held.size,released:0};
    if(endpoint(p,'runtime')?.token===session.token){
      try{
        const sent=await outsideRequest(()=>rpc(p,'runtime','runtime.input',{sequence:[...held.values()]},2000,session));
        result.cleanup.released=sent.completed;
      }catch(err){result.cleanup.error=err.message;}
    }else result.cleanup.error='Original game is offline';
  }
  result.elapsed_ms=Date.now()-start;
  if(p.report_path)atomic(path.resolve(p.report_path),JSON.stringify(result,null,2)+'\n');
  if(!result.passed)throw fault('SCENARIO_FAILED','Failed at step '+result.steps.length+' ('+result.steps.at(-1).op+')',result);
  return result;
}
