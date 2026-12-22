import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {root,godot,readJSON,fault,invalid} from '../config.mjs';
import {importEnv} from '../import-env.mjs';
import {projectPath,exec,nint,bounded,vec,name,str,unique,receipt,separateReport,sha,slash} from './util.mjs';
import {inspectGLB} from './glb.mjs';
import {destination} from './review.mjs';
import {checkCancelled} from '../requests.mjs';

const standard=[
 {name:'front',direction:[.55,.34,1]},
 {name:'rear',direction:[-.55,.34,-1]},
 {name:'side',direction:[1,.22,-.18]}
];
const allowed='size_px views renderer tolerance max_diff_ratio';
function only(obj,keys){
 if(!obj||typeof obj!=='object'||Array.isArray(obj)||Object.keys(obj).some(k=>!keys.split(' ').includes(k)))invalid('Expected an object using only '+keys);
}
export function validate(o){
 only(o,allowed);
 const size_px=nint(o.size_px??512,128,1536);
 const tolerance=nint(o.tolerance??12,0,255);
 const max_diff_ratio=bounded(o.max_diff_ratio??.01,0,1);
 const renderer=o.renderer??'gl_compatibility';
 if(!['gl_compatibility','forward_plus','mobile'].includes(renderer))invalid('Unknown Godot renderer');
 const requested=o.views??standard;
 if(!Array.isArray(requested)||!requested.length||requested.length>12)invalid('Provide 1..12 asset views');
 const views=requested.map(v=>{
  only(v,'name direction focus scale');
  const direction=vec(v.direction),focus=vec(v.focus??[0,0,0]);
  if(Math.hypot(...direction)<.0001)invalid('Nonzero camera direction required');
  if(focus.some(n=>Math.abs(n)>.5))invalid('Use focus offsets from the center in -0.5..0.5 of each reference dimension');
  return {name:name(v.name),direction,focus,scale:bounded(v.scale??1,.04,3)};
 });
 distinct(views);
 return {size_px,renderer,views,tolerance,max_diff_ratio};
}
function distinct(values){
 if(new Set(values.map(x=>x.name.toLowerCase())).size!==values.length)invalid('Names must be unique');
}
function input(p,s){
 const file=path.isAbsolute(str(s,'GLB'))?s:projectPath(p,s);
 if(!file.toLowerCase().endsWith('.glb')||!fs.lstatSync(file,{throwIfNoEntry:false})?.isFile())invalid('Expected a regular GLB file');
 separateReport(p.report_path,file);
 const g=inspectGLB(file);
 return {file:fs.realpathSync(file),sha256:g.sha256,bytes:g.size};
}
export async function run(ctx){
 const {o,p}=ctx;
 const batch='pairs'in o;
 only(o,allowed+(batch?' pairs dir':' file reference dir'));
 const {file,reference,dir,pairs,...settings}=o;
 const conf=validate(settings);
 const items=batch?pairs:[{name:'asset',file,...('reference'in o?{reference}:{})}];
 if(!Array.isArray(items)||!items.length||items.length>100)invalid('Select 1..100 items');
 const out=destination(ctx);
 const count=items.length*conf.views.length;
 if(count*conf.size_px**2>48*1024*1024)invalid('Over 48 MP of views. Reduce resolution or split the batch');
 const inputs=items.map(row=>{
  checkCancelled();
  only(row,'name file reference');
  return {name:name(row.name),candidate:input(p,row.file),...('reference'in row?{reference:input(p,row.reference)}:{})};
 });
 distinct(inputs);
 const engine=godot(p);
 const folder=unique(out,'asset-views');
 const work=fs.mkdtempSync(path.join(os.tmpdir(),'gp-views-'));
 const targets=inputs.map((entry,i)=>({name:entry.name,file:slash(entry.candidate.file),
  stem:slash(path.join(folder,String(i+1).padStart(3,'0'))),...(entry.reference?{reference:slash(entry.reference.file)}:{})}));
 try{
  fs.writeFileSync(path.join(work,'project.godot'),'config_version=5\n[application]\nconfig/name="Godot Pipeline Asset QA"\n[rendering]\nanti_aliasing/quality/use_taa=false\n');
  fs.copyFileSync(path.join(root,'lib/studio/asset_views.gd'),path.join(work,'run.gd'));
  fs.copyFileSync(path.join(root,'addons/godot_pipeline/image_diff.gd'),path.join(work,'image_diff.gd'));
  fs.writeFileSync(path.join(work,'request.json'),JSON.stringify({...conf,items:targets}));
  const task=await exec(engine,['--path',work,'--no-header','--resolution','160x160','--minimized','--rendering-method',conf.renderer,
    '--disable-render-loop','--script','res://run.gd'],{cwd:work,timeout:p.timeout,env:importEnv(engine)});
  const data=readJSON(path.join(work,'result.json'));
  if(task.exit||!data?.ok||data.items.length!==targets.length||/^(?:SCRIPT |SHADER )?ERROR:/m.test(task.log)){
   throw fault('ASSET_VIEW','Godot render or image comparison failed',{exit:task.exit,folder,error:data?.items.find(x=>x.error),log:task.log.slice(-2400)});
  }
  let comparisons=0,failures=0,peak=0,blank=0,shots=0;
  const issues=[];
  for(const [i,item] of data.items.entries()){
   checkCancelled();
   if(item.name!==inputs[i].name||item.comparisons.length!==(inputs[i].reference?conf.views.length:0))
    throw fault('ASSET_VIEW','Incomplete comparison',{i,folder});
   for(const role of ['reference','candidate']){
    const src=inputs[i][role];if(!src)continue;
    if(src.sha256!==sha(src.file))throw fault('CONFLICT','Input changed during rendering',{file:src.file,folder});
    const section=item[role];
    if(section.shots.length!==conf.views.length)throw fault('ASSET_VIEW','Incomplete capture',{i,role,folder});
    section.input=src;
    for(const capture of section.shots){
     shots++;
     capture.sha256=sha(capture.file);
     if(!capture.visible)blank++;
    }
   }
   for(const row of item.comparisons){
    comparisons++;
    if(row.diff_path)row.diff_sha256=sha(row.diff_path);
    if(!row.passed)failures++;
    peak=Math.max(peak,row.diff_ratio??0);
   }
   if(!item.passed)issues.push(item.name);
  }
  const report=path.join(folder,'asset-views.json');
  const summary={passed:!issues.length,folder,report,studio_sha256:sha(path.join(work,'run.gd')),diff_sha256:sha(path.join(work,'image_diff.gd')),engine:data.engine,device:data.device,settings:conf,count:items.length,shots,comparisons,
   failures,blank,peak_diff_ratio:peak,issues,
   scope:'Godot GLTFDocument, default pose, fixed lighting without authored lights. Orthographic cameras fitted to reference bounds. RGBA8 pixels transparent in both images are excluded. Empty views fail. Project import settings, animation and level lighting are not covered.'};
  const full_report={...summary,items:data.items};
  receipt(report,full_report);
  return {...summary,items:data.items.slice(0,3),truncated:data.items.length>3,full_report};
 }finally{
  fs.rmSync(work,{recursive:true,force:true,maxRetries:4,retryDelay:120});
 }
}