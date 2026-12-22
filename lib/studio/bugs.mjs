import fs from 'node:fs';
import path from 'node:path';
import {local,readJSON,atomic,invalid} from '../config.mjs';
import {unique,str,receipt,exists,sha} from './util.mjs';
import {checkCancelled} from '../requests.mjs';

export async function evidence({o,p,call,live},dir,scenario,steps){
 const title=str(o.title??'运行时检查失败');
 const warnings=[];
 async function attempt(label,fn){
  try{return await fn()}catch(e){checkCancelled();warnings.push({source:label,reason:e.message});return null}
 }
 const status=await call('runtime.status');
 const data={title,created:new Date().toISOString(),status,details:o.details??'',warnings,steps,scenario,paths:[],files:[]};
 const shot=path.join(dir,'frame.png');
 const shotInfo=await attempt('capture',()=>call('runtime.capture',{output_path:shot,max_resolution:1440,settle_frames:3}));
 if(shotInfo&&exists(shot))data.screenshot={file:shot,sha256:sha(shot),...shotInfo};
 data.logs=await attempt('logs',()=>call('runtime.logs',{limit:120}));
 data.performance=await attempt('performance',()=>call('runtime.perf'));
 if(o.player){
  data.contacts=await attempt('contacts',()=>call('runtime.contacts',{path:o.player}));
  data.player={path:o.player};
  for(const key of ['global_position','global_rotation','velocity'])data.player[key]=(await attempt(key,()=>call('runtime.get_prop',{path:o.player,prop:key})))?.value;
 }
 if(o.include_tree)data.tree=await attempt('tree',()=>call('runtime.tree',{max_depth:5}));
 if (o.player&&data.player.global_position?.type==='Vector3'){
  const pose=await attempt('aim',()=>live('runtime','world.pose',{path:o.player,exclude:[o.player],...(o.goal?{goal:o.goal}:{})}));
  if(pose)data.probe={tick:pose.tick,camera:pose.camera,eye:pose.eye,aim:pose.aim,obstacle:pose.obstacle,safe_fraction:pose.safe_fraction};
 }
 // Keep the original POV. A second image is explicitly marked as a
 // contextual camera and never moves the actor or changes the input stream.
 const eye=data.probe?.eye,hit=data.probe?.aim;
 let camera=o.context_view;
 if(camera===undefined&&eye&&hit?.point&&hit.distance<1.2&&hit.distance>.002){
  const dx=eye[0]-hit.point[0],dz=eye[2]-hit.point[2],d=Math.hypot(dx,dz);
  if(d>.002)camera={pos:[eye[0]+3.1*dx/d,eye[1]+.1,eye[2]+3.1*dz/d],look_at:hit.point,fov:68};
 }
 if(camera&&data.screenshot){
  const file=path.join(dir,'context.png');
  const shot=await attempt('context_view',()=>call('runtime.capture',{pos:camera.pos,look_at:camera.look_at,fov:camera.fov??68,output_path:file,max_resolution:1280,settle_frames:32}));
  if(shot&&exists(file))data.context_view={file,camera,sha256:sha(file),...shot};
 }
 const touching=Array.from(new Set((data.contacts?.contacts??[]).map(x=>x.path).filter(Boolean)));
 const paths=new Set([...(o.paths??[]),o.player,scenario?.steps?.at(-1)?.details?.path,data.probe?.obstacle,data.probe?.aim?.path,...touching].filter(Boolean));
 const sources=new Set([status.scene]);
 for(const node of [...paths].slice(0,30)){
  const info=await attempt('survey '+node,()=>call('world.survey',{options:{path:node,limit:14}}));
  if(info){
   data.paths.push({node,info});
   for(const item of info.items)if(item.script?.startsWith('res://'))sources.add(item.script);
  }
 }
 for(const source of sources){
  if(!source?.startsWith('res://'))continue;
  const file=local(p,source);
  if(!exists(file))continue;
  const lines=fs.readFileSync(file,'utf8').split(/\r?\n/);
  const matches=lines.flatMap((line,i)=>[...paths].some(node=>line.includes('"'+node.split('/').at(-1)+'"'))?[i+1]:[]).slice(0,40);
  data.files.push({source,file,lines:matches,sha256:sha(file)});
 }
 const record=receipt(path.join(dir,'evidence.json'),data);
 if(steps?.length)receipt(path.join(dir,'steps.json'),steps);
 const md=path.join(dir,'report.md');
 const problem=scenario?.steps?.find(x=>!x.passed);
 const content=['# '+title,'','采集于 '+data.created+'，场景为 `'+status.scene+'`，物理帧为 '+status.physics_ticks+'。','',
  ...(problem?['第 '+(scenario.steps.indexOf(problem)+1)+' 步 `'+problem.op+'` 失败。'+problem.message,'']:[]),
  typeof data.details==='string'?data.details:'```json\n'+JSON.stringify(data.details,null,2)+'\n```','',
  ...(data.player?.global_position?.args?['玩家所在位置为 `'+JSON.stringify(data.player.global_position.args)+'`。','']:[]),
  ...(touching.length?['当前物理帧接触到 '+touching.map(x=>'`'+x+'`').join('、')+'。','']:[]),
  ...(data.probe?.aim?.path?['从相机向前发射的射线命中 `'+data.probe.aim.path+'`，距离约 '+data.probe.aim.distance.toFixed(3)+' 个场景单位。','']:[]),
  ...(data.probe?.obstacle?['向目标位置扫掠时遇到 `'+data.probe.obstacle+'`。','']:[]),
  ...(data.context_view?['### 附近环境','', '临时观察机位展示阻挡物周围的环境，角色位置未更改。','', '![环境画面](./context.png)','']:[]),
  ...(data.screenshot?['### 角色第一视角','','![现场画面](./frame.png)','']:[]),
  ...(steps?.length?['## 复现步骤','','[下载操作序列](./steps.json)','',...steps.map((s,i)=>(i+1)+'. '+(s.op??s.name??String(s))+(s.path?'  `'+s.path+'`':'')),'']:[]),
  '## 涉及文件','',...data.files.map(f=>'- `'+f.source+'`'+(f.lines.length?'，相关行 '+f.lines.join('、'):'')),'',
  '[完整日志、碰撞信息及现场数据](./evidence.json)','',...warnings.map(w=>'- '+w.source+' 采集未完成，'+w.reason),''];
 atomic(md,content.join('\n'));
 return {title,dir,markdown:md,json:record,screenshot:data.screenshot?.file,context_view:data.context_view?.file,warnings,full_report:data};
}
export async function run(ctx){
 const {op,p,o,call}=ctx;
 if(o.paths!==undefined&&(!Array.isArray(o.paths)||o.paths.some(x=>typeof x!=='string')))invalid('paths must be node paths');
 if(o.goal!==undefined||o.context_view){
  const {vec,bounded}=await import('./util.mjs');
  if(o.goal!==undefined)vec(o.goal);
  if(o.context_view){vec(o.context_view.pos);vec(o.context_view.look_at);bounded(o.context_view.fov??68,5,160)}
 }
 const dir=unique(o.dir,op==='bug'?'bug':'scenario');
 if(op==='bug')return evidence(ctx,dir,null,o.steps);
 const steps=o.file?readJSON(local(p,str(o.file))):o.steps;
 if(!Array.isArray(steps))invalid('Supply a JSON steps array');
 let result;
 try{result=await call('runtime.test',{steps})}
 catch(e){
  if(e.errorCode!=='SCENARIO_FAILED')throw e;
  const bug=await evidence(ctx,dir,e.details,steps);
  return {passed:false,failure:e.details.steps.at(-1),bug:{json:bug.json,markdown:bug.markdown,screenshot:bug.screenshot,context_view:bug.context_view},full_report:bug.full_report};
 }
 return {passed:true,steps:result.steps.length,file:receipt(path.join(dir,'result.json'),result),full_report:result};
}
