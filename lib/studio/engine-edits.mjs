import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {godot,root,invalid,readJSON,install,fault} from '../config.mjs';
import {unique,receipt,str,sha,hash,exists,under,exec,resource,projectPath,cloneProject} from './util.mjs';
import {commit} from './journal.mjs';

const sources={
 body2d:'2D box collision and visible rectangle. dynamic?, color?, size?',
 body3d:'3D rigid/static body with box collider and mesh. dynamic?, size?, color?, roughness?, metallic?',
 trigger2d:'Area2D with rectangle collision. size?',trigger3d:'Area3D with box collision. size?',
 player2d:'CharacterBody2D with visible collision footprint. size?, color?',
 player3d:'CharacterBody3D with capsule and camera. size? scales a 1.75 m controller.',
 studio3d:'Procedural sky, directional key light and camera. energy?, size?',
 grid_map:'GridMap with a mesh library, collision and first tile. size?, color?',
 navigation2d:'Rectangular NavigationRegion2D with a polygon. size?',
 navigation3d:'Planar NavigationRegion3D and polygon. size?',
 sound2d:'AudioStreamPlayer2D. file?, db?, distance?, autoplay?',
 sound3d:'AudioStreamPlayer3D. file?, db?, distance?, autoplay?',
 hud:'CanvasLayer, panel, label, theme. text?, color?, text_color?, font_size?',
 joystick:'Touch Control with a normalized axis signal and finger tracking. x?, y?',
 interaction3d:'Area collider and self-contained toggle script. text?, size?',
 animation_state:'AnimationPlayer with empty loop clips and a connected state machine. clips?',
 animation_blend:'AnimationPlayer with empty loop clips and a 1D blend space. clips?',
 particles2d:'2D emitter. preset? fire|smoke|sparks|rain|snow|explosion, amount?, color?',
 particles3d:'3D emitter. preset? fire|smoke|sparks|rain|snow|explosion, amount?, color?',
 theme:'PanelContainer and Label theme. color?, text_color?, font_size?',
 material3d:'StandardMaterial3D. color?, roughness?, metallic?',
 shader_material:'ShaderMaterial. file? res://shader or built-in spatial shader, color?'
};
export const recipes=Object.entries(sources).map(([name,description])=>({name,kind:['theme','material3d','shader_material'].includes(name)?'resource':'scene',description}));
const tag=id=>{if(typeof id!=='string'||!/^[\p{L}\p{N}_ -]{1,96}$/u.test(id)||['Start','End'].includes(id))invalid('Invalid name '+String(id));return id};
export function validateParams(p,r,q){
 if(!q||typeof q!=='object'||Array.isArray(q))invalid('Expected recipe parameters');
 if(q.name)tag(q.name);
 if(q.file&&!exists(projectPath(p,q.file)))invalid('Missing source '+q.file);
 if(q.clips&&(!Array.isArray(q.clips)||q.clips.length<2||q.clips.length>16||q.clips.some(id=>!tag(id))||new Set(q.clips).size!==q.clips.length))invalid('Distinct clip names required');
 for(const k of ['size','amount','font_size','energy','metallic','roughness','db','distance','x','y'])if(k in q&&!Number.isFinite(q[k]))invalid('Invalid number '+k);
}
const record=x=>!!x&&typeof x==='object'&&!Array.isArray(x);
// A project clone intentionally has the bridge removed. Never use the clone's
// project.godot as an edit result. Patch only the selected [input] assignments
// in the original bytes, after Godot has parsed and round-tripped each action.
function prepareInputs(dest,row,key){
 const buf=fs.readFileSync(dest),text=buf.toString('utf8');
 if(!Buffer.from(text).equals(buf)||buf.length>8*1024*1024)invalid('Expected a UTF-8 project file up to 8 MiB');
 const before=hash(buf);
 if(row.expected!==undefined&&row.expected!==before)throw fault('CONFLICT','Stale '+key);
 if(!Array.isArray(row.steps)||!row.steps.length||row.steps.length>128||row.recipe||row.root_type)invalid('Supply 1..128 input_action steps for project.godot');
 const nl=text.includes('\r\n')?'\r\n':'\n';
 const blocks=[...text.matchAll(/^[ \t]*\[([^\]\r\n]+)\][ \t]*(?:;[^\r\n]*)?\r?$/gm)];
 const selected=blocks.filter(x=>x[1].trim()==='input');
 if(selected.length>1||selected.length!==[...text.matchAll(/^[ \t]*\[\s*input\s*\]/gm)].length)invalid('Ambiguous input section');
 const target=selected[0],start=target?.index??text.length,end=target?blocks[blocks.indexOf(target)+1]?.index??text.length:text.length;
 const section=text.slice(start,end),seen=new Set(),ranges=[];
 const validNumber=(n,lo,hi)=>Number.isSafeInteger(n)&&n>=lo&&n<=hi;
 const names=['physical_keycode','keycode','mouse_button','joy_button','joy_axis'];
 const steps=row.steps.map(a=>{
  if(!record(a)||a.op!=='input_action'||typeof a.name!=='string'||!/^[\p{L}\p{N}_.-]{1,96}$/u.test(a.name)||seen.has(a.name)||
     Object.keys(a).some(k=>!['op','mode','name','events','deadzone'].includes(k)))invalid('Expected one input_action per unique action name');
  seen.add(a.name);
  const mode=a.mode??'merge',events=a.events??[];
  if(!['merge','remove','replace','delete'].includes(mode)||!Array.isArray(events)||events.length>128||
     (a.deadzone!==undefined&&(!Number.isFinite(a.deadzone)||a.deadzone<0||a.deadzone>1))||
     (mode==='delete'&&(a.events!==undefined||a.deadzone!==undefined))||(mode==='remove'&&(!events.length||a.deadzone!==undefined))||
     (mode==='merge'&&!events.length&&a.deadzone===undefined)||(mode==='replace'&&a.events===undefined))invalid('Invalid input edit or deadzone');
  for(const e of events){
   if(!record(e)||names.filter(k=>Object.hasOwn(e,k)).length!==1)invalid('Choose one keyboard, mouse or joypad binding');
   const k=names.find(k=>Object.hasOwn(e,k)),v=e[k],mods=k.startsWith('joy')?[]:['ctrl','alt','shift','meta'];
   if(Object.keys(e).some(n=>![k,'device',...mods,...(k==='joy_axis'?['direction']:[])].includes(n))||
     mods.some(n=>e[n]!==undefined&&typeof e[n]!=='boolean')||!validNumber(e.device===undefined?-1:e.device,-1,255))invalid('Invalid binding modifiers or device');
   if(k.endsWith('keycode')?!(validNumber(v,1,0x1ffffff)||typeof v==='string'&&v.length>0&&v.length<48):
       k==='mouse_button'?!validNumber(v,1,9):k==='joy_button'?!validNumber(v,0,127):
       !validNumber(v,0,9)||![-1,1].includes(e.direction))invalid('Invalid input event code or axis direction');
  }
  const matches=[...section.matchAll(/^[ \t]*([^;\r\n=]+?)[ \t]*=[ \t]*/gm)].filter(m=>m[1].trim()===a.name||m[1].trim()===JSON.stringify(a.name));
  if(matches.length>1)invalid('Duplicate input action '+a.name);
  if(!matches.length&&['remove','delete'].includes(mode))invalid('Missing input action '+a.name);
  let item='';
  if(matches.length){
   const m=matches[0],from=m.index,base=from+m[0].length;
   let braces=0,quote=false,finish=-1;
   for(let i=base;i<section.length;i++){
    const c=section[i];
    if(quote&&c==='\\'){i++;continue}
    if(c==='"'){quote=!quote;continue}
    if(quote)continue;
    if(c===';'){while(i<section.length&&section[i]!=='\n')i++;continue}
    if(c==='{')braces++;
    else if(c==='}'&&--braces===0){finish=i+1;break}
    else if(!braces&&!/\s/.test(c))invalid('Expected an action dictionary');
   }
   if(finish<0||!/^[ \t]*(?:;[^\r\n]*)?(?:\r?\n|$)/.test(section.slice(finish)))invalid('Malformed action '+a.name);
   item=section.slice(from,finish);
   ranges.push({name:a.name,from,to:finish});
  }
  return {...a,mode,events,item};
 });
 const originals=Object.fromEntries(steps.map(s=>[s.name,s.item]));
 const apply=report=>{
  const patches=report.patches;
  delete report.patches;
  if(!Array.isArray(patches)||patches.length!==steps.length||patches.some((p,i)=>p.name!==steps[i].name||typeof p.text!=='string'))throw fault('SCENE_EDIT','Missing input verification');
  let fragment=section;
  const map=new Map(patches.map(p=>[p.name,p.text.replace(/\r?\n/g,nl)]));
  for(const r of ranges.sort((a,b)=>b.from-a.from))fragment=fragment.slice(0,r.from)+map.get(r.name)+fragment.slice(r.to);
  for(const s of steps)if(!originals[s.name]){
   if(!target&&!fragment)fragment=(text.endsWith('\n')?'':nl)+nl+'[input]'+nl;
   if(!fragment.endsWith('\n'))fragment+=nl;
   fragment+=nl+map.get(s.name)+nl;
  }
  return Buffer.from(text.slice(0,start)+fragment+text.slice(end));
 };
 return {path:key,kind:'input',steps,before,apply,expected:row.expected};
}
function prepare(p,row){
 if(!record(row))invalid('Expected resource entry');
 const dest=projectPath(p,row.path),key=resource(p,dest);
 if(key==='res://project.godot')return prepareInputs(dest,row,key);
 const category=key.endsWith('.tscn')?'scene':key.endsWith('.tres')?'resource':null;
 if(!category||key.startsWith('res://addons/godot_pipeline/'))invalid('Select a text Godot scene or resource outside the bridge');
 if(row.recipe){
  const r=recipes.find(x=>x.name===row.recipe);
  if(!r||r.kind!==category)invalid('Invalid recipe and file type');
  validateParams(p,r,row.params??{});
 }else if(!exists(dest)&&!row.root_type)invalid('A new file needs root_type or recipe');
 if(!Array.isArray(row.steps??[])||(row.steps??[]).length>1000)invalid('Up to 1000 operations per file');
 const used=new Set();
 for(const step of row.steps??[]){
  if(!record(step)||typeof step.op!=='string')invalid('Expected an operation object');
  if(step.props!==undefined&&!record(step.props))invalid('Expected a property dictionary');
  if(!['create','set','delete','rename','reparent','duplicate','connect','disconnect','script','group','animation','tile','instance','mesh_item','visual_node','visual_link','visual_remove','visual_set','visual_group','visual_move','visual_unlink','visual_mode'].includes(step.op))invalid('Unknown scene step');
  if(step.name)tag(step.name);
  if(step.op==='mesh_item'){
   for(const k of ['merge','replace'])if(step[k]!==undefined&&typeof step[k]!=='boolean')invalid('Expected boolean '+k);
   if(step.id!==undefined&&used.has(step.id))invalid('Duplicate library item ID');
   if(step.id!==undefined)used.add(step.id);
   if(typeof step.file!=='string'||!step.file.startsWith('res://')||!fs.statSync(projectPath(p,step.file),{throwIfNoEntry:false})?.isFile())invalid('Use an existing res:// mesh or scene');
   if(!['none','convex','trimesh'].includes(step.collision??'none'))invalid('Unknown collision kind');
   if(step.id!==undefined&&(!Number.isSafeInteger(step.id)||step.id<0||step.id>65535))invalid('Invalid library ID');
   tag(step.name);
  }
  if(step.op.startsWith('visual_')){
   if(!['vertex','fragment','light','start','process','collide','start_custom','process_custom','sky','fog'].includes(step.stage??'fragment'))invalid('Invalid shader stage');
   if(step.op==='visual_mode'&&!['spatial','canvas_item','particles','sky','fog'].includes(step.mode))invalid('Unknown shader mode');
   if(step.op!=='visual_mode'){
    for(const k of (['visual_link','visual_unlink'].includes(step.op)?['from','from_port','to','to_port']:['id']))if(!Number.isSafeInteger(step[k])||step[k]<0||step[k]>65535)invalid('Invalid graph ID or port '+k);
    if(step.pos!==undefined&&(!Array.isArray(step.pos)||step.pos.length!==2||!step.pos.every(Number.isFinite)))invalid('Expected graph position pair');
    if(step.op==='visual_node'&&typeof step.type!=='string')invalid('Expected visual shader node type');
    if(step.op==='visual_set'&&(typeof step.key!=='string'||!('value' in step)))invalid('Expected graph property and value');
    if(step.op==='visual_move'&&!step.pos)invalid('Expected graph coordinates');
    if(step.op==='visual_group'&&(!Array.isArray(step.members)||step.members.length>1000||new Set(step.members).size!==step.members.length||!step.members.every(n=>Number.isSafeInteger(n)&&n>=2&&n!==step.id&&n<=65535)))invalid('Expected node IDs');
   }
  }
  for(const k of ['node','parent','target'])if(step[k]!==undefined){
   const v=str(step[k]);if(v.startsWith('/')||v.split('/').includes('..')||v.includes(':'))invalid('Relative node paths only');
  }
  if(step.file&&!exists(projectPath(p,step.file))&&!step.file.startsWith('res://'))invalid('Need a project resource');
 }
 const before=exists(dest)?sha(dest):null;
 if(row.expected!==undefined&&before!==row.expected)throw fault('CONFLICT','Stale '+key);
 return {path:key,kind:category,recipe:row.recipe,params:row.params??{},steps:row.steps??[],root_type:row.root_type,before,expected:row.expected};
}
export async function run({p,op,o,base}){
 if(op==='recipes')return {recipes:recipes.filter(r=>!o.kind||r.kind===o.kind)};
 if(op==='mesh_library'||op==='visual_shader'){
  if(!str(o.path).endsWith('.tres'))invalid('Expected a text resource');
  const mesh=op==='mesh_library';
  if(mesh&&o.items!==undefined&&(!Array.isArray(o.items)||!o.items.length||o.items.some(v=>!record(v))))invalid('Provide mesh items');
  if(!mesh&&o.steps!==undefined&&!Array.isArray(o.steps))invalid('Provide shader steps');
  const steps=mesh?(o.items??[]).map(v=>({...v,op:'mesh_item'})):[...(o.mode?[{op:'visual_mode',mode:o.mode}]:[]),...(o.steps??[])];
  if(!steps.length&&(!exists(projectPath(p,o.path))||o.apply))invalid('Inspection requires an existing file and no apply flag');
  if(!mesh&&steps.some(s=>typeof s?.op!=='string'||!s.op.startsWith('visual_')))invalid('Invalid shader operation');
  o={...o,scenes:[{path:o.path,root_type:mesh?'MeshLibrary':'VisualShader',steps,expected:o.expected}]};
 }
 const entries=op==='recipe'?[{...o,recipe:o.name}]:o.scenes;
 if(!Array.isArray(entries)||entries.length<1||entries.length>64)invalid('Supply 1..64 scene or resource entries');
 const rows=entries.map(row=>prepare(p,row));
 if(new Set(rows.map(r=>r.path.toLowerCase())).size!==rows.length)invalid('List all changes to the same resource in one entry');
 if(o.apply&&rows.some(r=>r.before!==null&&!r.expected))invalid('Expected SHA-256 required to overwrite a resource');
 const dir=unique(o.dir??os.tmpdir(),'godot-author'),folder=path.join(dir,'project');
 const cp=cloneProject(base,folder,true);
 try{
  install(cp,true);
  const file=receipt(path.join(dir,'plan.json'),rows),out=path.join(dir,'result.json');
  for(const row of rows)fs.mkdirSync(path.dirname(projectPath(cp,row.path)),{recursive:true});
  const args=['--headless','--path',folder,'--script',path.join(root,'lib/studio/author.gd'),'--',file,out,
   path.join(root,'addons/godot_pipeline/recipe_factory.gd'),path.join(root,'addons/godot_pipeline/variant_codec.gd')];
  const res=await exec(godot(p),args,{cwd:folder,timeout:p.timeout});
  const status=readJSON(out);
  if(res.exit||!status?.passed||/\b(?:SCRIPT |SHADER )?ERROR:/.test(res.log))throw fault('SCENE_EDIT',status?.reason||'Godot edit or reload failed',res.log.length<=3500?res.log:res.log.slice(0,2500)+'\n…\n'+res.log.slice(-900));
  if(status.rows.length!==rows.length)throw fault('SCENE_EDIT','Incomplete edit receipt');
  if((op==='mesh_library'||op==='visual_shader')&&!rows[0].steps.length)return {verified:status.rows,files:rows.map(r=>({path:r.path,before:r.before,after:r.before})),applied:false,unchanged:true};
  const plan=rows.map((r,i)=>({path:r.path,expected:r.before,data:r.kind==='input'?r.apply(status.rows[i]):fs.readFileSync(projectPath(cp,r.path))}));
  return {verified:status.rows,...commit(p,plan,{label:o.label??'Godot '+op,apply:o.apply}),...(o.keep_stage?{folder}:{})};
 }finally{
  if(!o.keep_stage&&under(dir,folder)&&path.basename(folder)==='project'&&!fs.lstatSync(dir).isSymbolicLink())fs.rmSync(dir,{recursive:true,force:true,maxRetries:3});
 }
}
