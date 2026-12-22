// Batch mode for blender.compare. Inputs are existing GLBs, never Blender commands.
// All checks must finish on the same pinned bytes before complete may become true.
import fs from 'node:fs';
import path from 'node:path';
import {setImmediate as yieldToIO} from 'node:timers/promises';
import {fault,invalid} from '../config.mjs';
import {checkCancelled} from '../requests.mjs';
import {str,name,nint,bounded,projectPath,separateReport,unique,receipt,sha} from './util.mjs';
import {rules,run as structure} from './asset-policy.mjs';
import {layoutMode} from './node-layout.mjs';
import {destination} from './review.mjs';
import {validate as viewsConfig,run as render} from './asset-views.mjs';
import {engineClip,run as sample} from './animation.mjs';

const policyFields=['triangles','vertices','meshes','images','skins','materials','lights','cameras',
 'targets','channels','skinned','with_uv','with_normals','with_tangents','morphs','bones',
 'animations','extensions','mesh_morph_bindings','tangent_signs','primitive_attributes',
 'image_payloads','pbr_slots','pbr_content','material_declarations'];
function only(o,fields){
 if(!o||typeof o!=='object'||Array.isArray(o)||Object.keys(o).some(k=>!fields.split(' ').includes(k)))
  invalid('Use an object with only '+fields);
}
function config(o){
 only(o,'pairs dir budget appearance_checks pose_check reject_changes limit hierarchy');
 if(!Array.isArray(o.pairs)||!o.pairs.length||o.pairs.length>100)invalid('Provide 1..100 named GLB pairs');
 const limit=nint(o.limit??12,1,100),budget=rules(o.budget);
 const reject_changes=o.reject_changes===undefined?[]:o.reject_changes;
 if(!Array.isArray(reject_changes)||reject_changes.some(k=>!policyFields.includes(k))||new Set(reject_changes).size!==reject_changes.length)
  invalid('Select distinct reject_changes from '+policyFields.join(', '));
 const checks=o.appearance_checks===undefined?[]:o.appearance_checks;
 if(!Array.isArray(checks)||checks.length>3||(!checks.length&&'appearance_checks'in o))invalid('Specify 1..3 appearance checks or omit the field');
 const appearance_checks=checks.map(viewsConfig);
 if(new Set(appearance_checks.map(x=>x.renderer)).size!==checks.length)invalid('Choose each renderer once');
 const pixels=appearance_checks.reduce((n,c)=>n+c.size_px**2*c.views.length,0)*o.pairs.length;
 if(pixels>192*1024*1024)invalid('Over 192 MP of view pairs. Reduce resolution or split the batch');
 let pose_check;
 if('pose_check'in o){
  const v=o.pose_check;
  only(v,'samples tolerance time_tolerance require_motion strict_paths');
  for(const k of ['strict_paths','require_motion'])if(k in v&&typeof v[k]!=='boolean')invalid('Expected boolean '+k);
  pose_check={strict_paths:v.strict_paths??true,require_motion:v.require_motion??false,
    samples:nint(v.samples??33,2,601),tolerance:bounded(v.tolerance??.0001,0,1),time_tolerance:bounded(v.time_tolerance??.0001,0,1)};
 }
 return {limit,budget,reject_changes,appearance_checks,pose_check,hierarchy:layoutMode(o.hierarchy)};
}

function source(p,value,pin){
 const input=str(value,'GLB path');
 const file=path.isAbsolute(input)?input:projectPath(p,input);
 if(!file.toLowerCase().endsWith('.glb')||!fs.lstatSync(file,{throwIfNoEntry:false})?.isFile())
  invalid('Choose a regular GLB file');
 separateReport(p.report_path,file);
 if(pin!==undefined&&(typeof pin!=='string'||!/^[a-f0-9]{64}$/i.test(pin)))invalid('Invalid SHA-256 pin');
 return {file:fs.realpathSync.native(file),expected:pin?.toLowerCase()};
}
function pinned(item,digest){
 if(item.expected&&item.expected!==digest||item.sha256&&item.sha256!==digest)
   throw fault('CONFLICT','GLB bytes do not match this batch',{file:item.file,expected:item.sha256??item.expected,actual:digest});
 item.sha256=digest;
}
function poseTasks(row,a,b){
 const tasks=[];
 for(const clip of a.animations){
  const key=engineClip(clip);
  if(!clip.trim()||a.animations.filter(x=>engineClip(x)===key).length!==1||b.animations.filter(x=>engineClip(x)===key).length!==1){
   row.poses.push({clip,passed:false,reason:'Missing or ambiguous clip in the source or candidate'});
   row.failures.add('pose');
  }else tasks.push({clip,row});
 }
 return tasks;
}
const record=file=>({file,sha256:sha(file)});
const same=(pin,src)=>{if(src?.sha256!==pin.sha256)throw fault('CONFLICT','Inconsistent GLB evidence',{file:pin.file})};
export async function run(ctx){
 const {p,o}=ctx;
 const settings=config(o);
 const dir=destination(ctx);
 const rows=o.pairs.map(pair=>{
  only(pair,'name reference file reference_sha256 sha256');
  const reference=source(p,pair.reference,pair.reference_sha256);
  const candidate=source(p,pair.file,pair.sha256);
  return {name:name(pair.name),reference,candidate,failures:new Set(),poses:[],appearance:[]};
 });
 if(new Set(rows.map(r=>r.name.toLowerCase())).size!==rows.length)invalid('Duplicate pair name');
 // Check every requested pin before creating output or starting an engine.
 for(const row of rows){
  for(const input of [row.reference,row.candidate]){
   checkCancelled();pinned(input,sha(input.file));
  }
  await yieldToIO();
 }
 const folder=unique(dir,'glb-batch'),report=path.join(folder,'batch.json');
 const totals={pairs:rows.length,identical:0,structural:0,budget:0,invalid:0,animation_clips:0,pose_runs:0,channels_checked:0,
  views:0,blank:0,peak_diff_ratio:0,views_failed:0,passed:0};
 if(settings.hierarchy)totals.hierarchy={checked:0,passed:0,matching_paths:0,ordered:0,incomplete:0,reordered_parents:0,moved_slots:0};
 const proof=[],queue=[],valid=[];
 const compact=row=>({name:row.name,passed:!row.failures.size,failures:[...row.failures],changes:row.changes,hierarchy:row.hierarchy,
    clips:row.poses.length,peak_diff_ratio:row.appearance.length?Math.max(...row.appearance.map(x=>x.peak)):undefined});
 const started=new Date().toISOString();
 const progress=(stage,done=0,count=rows.length)=>receipt(report,{started,complete:false,passed:false,stage,done,count,totals});
 progress('structure');
 for(const [i,row] of rows.entries()){
  checkCancelled();
  let full;
  try{
   full=structure({p,op:'compare',o:{reference:row.reference.file,file:row.candidate.file,budget:settings.budget,hierarchy:settings.hierarchy}}).full_report;
  }catch(e){
   if(e.errorCode!=='INVALID_GLB')throw e;
   totals.invalid++;
   row.failures.add('invalid_glb');row.error=e.message;
   await yieldToIO();
   continue;
  }
  pinned(row.reference,full.reference.sha256);
  pinned(row.candidate,full.candidate.sha256);
  const {diff,budget}=full;
  const details=receipt(path.join(folder,'pair-'+(i+1)+'.json'),full);
  row.structure=record(details);
  row.identical=diff.identical;
  row.changes=diff.changes.map(v=>v.field);
  row.losses=diff.losses.map(v=>v.field);
  if(settings.hierarchy){
   const h=diff.hierarchy,t=totals.hierarchy;
   row.hierarchy={mode:h.mode,passed:h.passed,paths_equal:h.paths_equal,ordered_equal:h.ordered_equal,complete:h.complete,...h.totals};
   t.checked++;t.passed+=Number(h.passed);t.incomplete+=Number(!h.complete);
   t.matching_paths+=Number(h.paths_equal===true);t.ordered+=Number(h.ordered_equal===true);
   t.reordered_parents+=h.totals.reordered_parents;t.moved_slots+=h.totals.moved_slots;
   if(!h.passed)row.failures.add('hierarchy');
  }
  row.issues=budget.issues;
  if(!diff.passed)row.failures.add('structure');
  if(!budget.passed)row.failures.add('budget');
  const denied=row.changes.filter(k=>settings.reject_changes.includes(k));
  if(denied.length){row.rejected_changes=denied;row.failures.add('changes')}
  totals.identical+=Number(diff.identical);
  totals.structural+=Number(diff.passed);
  totals.budget+=Number(budget.passed);
  totals.animation_clips+=full.reference.animations.length;
  if(settings.pose_check)queue.push(...poseTasks(row,full.reference,full.candidate));
  valid.push(row);
  if(i%10===9)progress('structure',i+1);
  await yieldToIO();
 }
 if(queue.length>256||settings.pose_check&&queue.length*settings.pose_check.samples>16384)
  invalid('Over 256 clips or 16384 pose samples. Split this batch');
 for(const [i,{row,clip}] of queue.entries()){
  checkCancelled();
  progress('poses',i,queue.length);
  try{
   const data=await sample({p,o:{...settings.pose_check,reference:row.reference.file,file:row.candidate.file,clip}});
   same(row.reference,data.inputs[0]);same(row.candidate,data.inputs[1]);
   const evidence=receipt(path.join(folder,'pose-'+(i+1)+'.json'),data.full_report);
   const {checked,maximum,duration_delta}=data.comparison;
   row.poses.push({clip,passed:data.passed,checked,maximum,duration_delta,evidence:record(evidence)});
   totals.pose_runs++;
   totals.channels_checked+=checked;
   if(!data.passed)row.failures.add('pose');
  }catch(e){
   checkCancelled();
   if(e.errorCode!=='ANIMATION_CHECK')throw e;
   row.failures.add('pose');
   row.poses.push({clip,passed:false,reason:e.message,details:e.details});
  }
 }
 for(const c of settings.appearance_checks){
  const stride=Math.min(12,Math.floor(48*1024*1024/(c.views.length*c.size_px**2)));
  for(let start=0;start<valid.length;start+=stride){
   checkCancelled();progress(c.renderer,start,valid.length);
   const group=valid.slice(start,start+stride);
   const pairs=group.map(r=>({name:r.name,file:r.candidate.file,reference:r.reference.file}));
   const run=await render({...ctx,o:{...c,dir:folder,pairs}});
   const bundle=record(run.report);
   proof.push({renderer:c.renderer,engine:run.engine,device:run.device,first:start,pairs:group.length,...bundle});
   totals.views+=run.comparisons;
   totals.blank+=run.blank;
   totals.views_failed+=run.failures;
   totals.peak_diff_ratio=Math.max(totals.peak_diff_ratio,run.peak_diff_ratio);
   for(const [i,row] of group.entries()){
    const pair=run.full_report.items[i];
    same(row.reference,pair.reference.input);same(row.candidate,pair.candidate.input);
    const peak=Math.max(...pair.comparisons.map(x=>x.diff_ratio??0));
    const failed=pair.comparisons.filter(x=>!x.passed).map(x=>x.name);
    row.appearance.push({renderer:c.renderer,passed:pair.passed,peak,failed,report:bundle.file});
    if(!pair.passed)row.failures.add('appearance');
   }
  }
 }
 // Refuse a mixed-time report if an input changed while another pair was being checked.
 progress('verify');
 for(const row of rows){
  checkCancelled();
  for(const item of [row.reference,row.candidate])pinned(item,sha(item.file));
  if(!row.failures.size)totals.passed++;
  await yieldToIO();
 }
 if(totals.views!==valid.length*settings.appearance_checks.reduce((n,c)=>n+c.views.length,0)||
  (settings.pose_check&&valid.reduce((n,r)=>n+r.poses.length,0)!==totals.animation_clips))
   throw fault('INCOMPLETE','One or more checks did not return a result',{folder});
 checkCancelled();
 const failures=rows.filter(r=>r.failures.size).map(r=>r.name);
 const summary={started,finished:new Date().toISOString(),complete:true,passed:!failures.length,totals,failures,report,
  pose_check:!!settings.pose_check,renderers:settings.appearance_checks.map(c=>c.renderer),
  scope:'Existing GLB files only. Structural checks and per-file budgets always run. Views cover the default pose and fixed lights. Optional poses sample all original clips on valid inputs. No edits, fallback or automatic approval.'};
 const full_report={...summary,settings,proof,records:rows.map(r=>({...r,failures:[...r.failures],passed:!r.failures.size}))};
 receipt(report,full_report);
 const items=rows.map(compact).sort((a,b)=>Number(a.passed)-Number(b.passed));
 return {...summary,report_sha256:sha(report),truncated:items.length>settings.limit,items:items.slice(0,settings.limit),full_report};
}
