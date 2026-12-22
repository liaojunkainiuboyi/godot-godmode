import {separateReport} from './util.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {invalid,fault,local,readJSON,root,endpoint,alive} from '../config.mjs';
import {str,name,vec,bounded,unique,exists,receipt,projectPath,resource,sha,until} from './util.mjs';
import {session} from './blender-client.mjs';
import {inspectGLB} from './glb.mjs';
import {layoutMode} from './node-layout.mjs';
import {rules,evaluate,enforce,compareGLB,wantsTangents,run as policy} from './asset-policy.mjs';

const literal=v=>JSON.stringify(JSON.stringify(v));
// On Windows a guarded job receipt can be briefly unreadable while its writer
// closes/renames it. Retry only idempotent status reads, never submit_job.
export async function inspectJob(tool,id,pause=delay){
 let count=0;
 for(;;){
  try{
   const row=await tool('get_job_status',{job_id:id});
   if(row?.job_id&&row.job_id!==id)throw fault('INSTANCE_CHANGED','Different Blender job in response');
   return count?{...row,status_read_retries:count}:row;
  }catch(e){
   if(e.errorCode!=='BLENDER_MCP'||!/get_job_status/.test(e.message)||!/(?:Errno 13|WinError (?:5|32)|sharing violation|Permission denied)/i.test(e.message)||count>=5)throw e;
   await pause(35*2**count++);
  }
 }
}
function validateSelection(o){
 if(o.names&&(!Array.isArray(o.names)||!o.names.length||o.names.some(n=>typeof n!=='string'||!n)))invalid('names must list object names');
 if(o.collection)str(o.collection);
 if([o.file,o.collection,o.names].filter(Boolean).length>1)invalid('Select one of file, names, collection');
 if(o.edits){
  const e=o.edits;
  if(!o.file||typeof e!=='object'||Array.isArray(e)||Object.keys(e).some(k=>!['base_color','roughness','metallic','material'].includes(k)))invalid('Edit a private GLB material only');
  if(e.material)str(e.material);
  if(e.base_color)vec(e.base_color,4).forEach(n=>bounded(n,0,1));
  for(const k of ['roughness','metallic'])if(e[k]!==undefined)bounded(e[k],0,1);
 }
 for(const k of ['keep','preview','animations','tangents','blend_copy','save','replace'])if(k in o&&typeof o[k]!=='boolean')invalid('Use boolean '+k);
}
async function inventory({tool},o){
 const code=[
  'import bpy,json','s=bpy.context.scene','req=json.loads('+literal({names:o.names,collection:o.collection})+')',
  'lst=list(bpy.data.collections[req["collection"]].all_objects) if req.get("collection") else [s.objects[x] for x in req["names"]] if req.get("names") else list(bpy.context.selected_objects or s.objects)',
  'rows=[dict(name=x.name,type=x.type,selected=x.select_get(),size=list(x.dimensions),world=[list(r) for r in x.matrix_world],modifiers=[m.type for m in x.modifiers],shapes=[k.name for k in x.data.shape_keys.key_blocks][1:] if x.type=="MESH" and x.data.shape_keys else []) for x in lst[:250]]',
  'print("GP_INVENTORY="+json.dumps(dict(scene=s.name,file=bpy.data.filepath,units=s.unit_settings.scale_length,count=len(lst),objects=rows),ensure_ascii=False))'
 ].join('\n');
 const v=await tool('execute_blender_code',{code});
 const line=String(v).split('GP_INVENTORY=').at(-1).split('\n')[0];
 try{return JSON.parse(line)}catch{throw fault('BLENDER_INSPECT','Cannot inspect selection',String(v).slice(-340))}
}
async function cleanup(tool,r){
 if(!r.private_scene)return;
 const code=String.raw`import bpy,json
d=json.loads(`+literal({stage:r.private_scene,ids:r.owned_ids})+String.raw`)
s=bpy.data.scenes.get(d['stage'])
assert s and s.get('gp_stage')==d['stage'] and not any(w.scene==s for w in bpy.context.window_manager.windows)
bpy.data.scenes.remove(s)
for _ in range(5):
    count=0
    for kind,ids in d['ids'].items():
        group=getattr(bpy.data,kind)
        for obj in list(group):
            if obj.session_uid in ids and obj.users==0 and hasattr(group,'remove'):
                try:
                    group.remove(obj)
                    count+=1
                except (RuntimeError,TypeError):
                    pass
    if not count:
        break
print('GP_STAGE_RELEASED')`;
 const v=await tool('execute_blender_code',{code});
 if(!String(v).includes('GP_STAGE_RELEASED'))throw fault('BLENDER_CLEANUP','Inspect private stage before any retry',r.private_scene);
 r.released_stage=r.private_scene; r.private_scene=null;
}
export async function exchange(p,o,receive=false){
 validateSelection(o);
 const source=o.file?local(p,o.file):undefined;
 const mode=layoutMode(o.hierarchy);
 if(mode&&(!source||receive))invalid('Choose a GLB file to verify its exported hierarchy');
 const original=source?inspectGLB(source,true,mode):null;
 const preserve=o.preserve_source===true&&!receive;
 if(preserve&&(!source||o.edits||o.animations===false||o.tangents!==undefined))invalid('Preserving GLB bytes requires an unmodified source file');
 const label=name(o.label||'Asset');
 const id='gp'+randomUUID().replaceAll('-','').slice(0,22);
 const folder=unique(o.dir,label);
 const stage='GP_'+id;
 const spec={source,label,dir:folder,stage,preview:!!o.preview,blend_copy:!!o.blend_copy,animations:o.animations??true,
  animation_fps:original?.fps,
  lights:!!original?.lights,cameras:!!original?.cameras,
  shape_leaves:original?.skin_bindings?.filter(b=>b.only_weights)??[],
  tangents:!!(original&&wantsTangents(original)||o.tangents||o.budget?.require_tangents),edits:o.edits,names:o.names,collection:o.collection,keep:!!source,receive_only:receive||preserve};
 const meta={job_id:id,folder,stage,source_sha256:original?.sha256};
 const output=path.join(folder,'exchange.json');
 receipt(output,{...meta,state:'prepared'});
 return session(o,p,async({tool,status,addon,mark,check})=>{
  const ops=Object.fromEntries([...(source?['import_scene.gltf']:[]),...(!receive&&!preserve?['export_scene.gltf']:[]),...(spec.preview?['render.render']:[])].map(k=>[k,null]));
  for(const k of Object.keys(ops)){
   const op=await tool('inspect_blender_plugin',{operator:k});
   if(!op.properties)throw fault('BLENDER_OPERATOR','Missing RNA for '+k);
   ops[k]={properties:Object.keys(op.properties).length,poll:op.poll};
  }
  const script=fs.readFileSync(path.join(root,'lib','studio','roundtrip.py'),'utf8');
  const code='import json\nopts=json.loads('+literal(spec)+')\n'+script;
  const proof=path.join(folder,'blender.json');
  Object.assign(meta,{port:status.port,pid:status.pid,instance:status.instance,generation:status.generation,operators:ops});
  receipt(output,{...meta,state:'submitting'});
  mark(id);
  let job=await tool('submit_job',{job_id:id,code,verify:'receipt.is_file() and result["restored"]',timeout:120});
  while(['queued','running','verifying'].includes(job.state)){
   await delay(240);
   job=await inspectJob(tool,id);
   if(job.status_read_retries)meta.status_read_retries=(meta.status_read_retries??0)+job.status_read_retries;
  }
  if(job.job_id!==id||job.instance!==status.instance||job.generation!==status.generation)throw fault('INSTANCE_CHANGED','The active Blender job belongs to a different workspace',{job_id:id});
  if(job.state!=='verified'||!exists(proof)){
   receipt(output,{...meta,state:job.state||'unconfirmed',error:job.error});
   throw fault('BLENDER_JOB',job.error||'Check job '+id,job);
  }
  const scene=readJSON(proof);
  if(!scene?.restored||!scene.gui||!scene.meshes?.length)throw fault('BLENDER_JOB','No verified mesh receipt');
  const expected=path.join(folder,label+'.glb');
  const r={...meta,checkpoint:job.checkpoint,scene,receipt:output,mesh_checks:[]};
  try{
   await check();
   for(const mesh of scene.meshes.slice(0,100))r.mesh_checks.push(await tool('validate_mesh',{name:mesh.name}));
   if(!receive){
    if(preserve){
     if(scene.path||!scene.restored||sha(source)!==original.sha256)throw fault('CONFLICT','Source or Blender stage changed during inspection');
     fs.copyFileSync(source,expected,fs.constants.COPYFILE_EXCL);
     if(sha(expected)!==original.sha256)throw fault('CONFLICT','Verified import copy differs from its source');
    }else if(scene.path!==expected)throw fault('BLENDER_JOB','Unexpected export path');
    r.transfer=preserve?'verified_import_source':'blender_export';
    r.glb=inspectGLB(expected,true,mode);
    const checkGLB=await tool('validate_glb',{path:expected});
    if(checkGLB.animation_pointer||checkGLB.embedded_images!==r.glb.embedded_images||checkGLB.meshes?.length!==r.glb.meshes.length)throw fault('GLB_MISMATCH','MCP and file manifest differ');
    r.mcp_validated=true;
    if(o.budget)r.budget=enforce(r.glb,o.budget);
    if(o.edits){
     const checks=[];
     for(const c of scene.changes||[]){
      const m=r.glb.materials.find(x=>x.name===c.material);
      const expected=[c.new].flat(),actual=[m?.[c.slot]].flat();
      checks.push({...c,actual,passed:expected.length===actual.length&&expected.every((x,i)=>Math.abs(x-actual[i])<.0001)});
     }
     r.material_checks=checks;
     if(!checks.length||checks.some(c=>!c.passed))throw fault('FIDELITY_LOSS','PBR change not preserved by Blender exporter',checks);
    }
    if(original){
     const morphs=g=>g.meshes.flatMap(x=>x.target_names).sort();
     r.structural=compareGLB(original,r.glb,mode);
     // The bounded comparison result is enough for placement. Keep full
     // before/after entries available via blender.compare with report_path.
     if(mode)delete r.glb.hierarchy;
     r.comparison={in_triangles:original.triangles,out_triangles:r.glb.triangles,in_images:original.embedded_images,out_images:r.glb.embedded_images,
       source_unchanged:sha(source)===original.sha256,morph_names_preserved:JSON.stringify(morphs(original))===JSON.stringify(morphs(r.glb))};
     if(r.glb.triangles!==original.triangles)throw fault('FIDELITY_LOSS','Triangle count changed on Blender export. Check geometry before replacement.',r.comparison);
     if(mode&&!r.structural.hierarchy.passed)
      throw fault('FIDELITY_LOSS','Blender export did not preserve the requested node hierarchy',{job_id:id,receipt:output,hierarchy:r.structural.hierarchy});
     const loss=r.structural.losses.filter(x=>['morphs','targets','skins','skinned','bones','with_tangents','with_normals','with_uv','primitive_attributes','lights','cameras'].includes(x.field)||spec.animations&&['animations','channels'].includes(x.field));
     if(loss.length)throw fault('FIDELITY_LOSS','Skin, morph, primitive attribute, light, camera or animation data lost during Blender export',loss);
     if(!r.comparison.source_unchanged||!r.comparison.morph_names_preserved||r.glb.skins<original.skins||r.glb.embedded_images<original.embedded_images||original.animations.length&&spec.animations&&!r.glb.animations.length)
       throw fault('FIDELITY_LOSS','Source changed or image, skin, morph or animation lost',r.comparison);
    }
   }
  }catch(error){
   r.state='rejected';
   r.reason={code:error.errorCode||'EXPORT_CHECK',message:error.message,details:error.details};
   throw error;
  }finally{
   try{
    if(source&&!o.keep)await cleanup(tool,scene);
   }catch(error){
    r.state='inspect_stage';r.cleanup_error=error.message;
    throw error;
   }finally{
    if(!scene.private_scene)delete scene.owned_ids;
    if(r.state)receipt(output,r);
   }
  }
  r.state='verified';
  receipt(output,r);
  return r;
 },true);
}
export async function run(ctx){
 const {op,o,p}=ctx;
 if('reconcile'in o){
  if(op!=='roundtrip')invalid('Use reconcile only on a pinned no-edit roundtrip');
  return (await import('./reconcile.mjs')).reconcile(ctx,exchange);
 }
 if(op==='compare'&&'pairs'in o)return (await import('./batch-compare.mjs')).run(ctx);
 if(op==='audit'||op==='compare')return policy(ctx);
 if('hierarchy'in o){
  if(!['roundtrip','send'].includes(op)||!o.file)invalid('Use hierarchy with a GLB roundtrip or send');
  layoutMode(o.hierarchy);
 }
 if('appearance_check'in o&&op!=='send')invalid('Use appearance_check with send, or review.asset_views');
 if('preserve_source'in o&&(op!=='send'||typeof o.preserve_source!=='boolean'))invalid('Use boolean preserve_source on send only');
 if(o.budget!==undefined){
  if(!['send','validate','roundtrip','export'].includes(op))invalid('Asset budget applies to export, roundtrip, send and validate');
  rules(o.budget);
 }
 validateSelection(o);
 if(o.file)separateReport(p.report_path,local(p,o.file));
 if(o.target)separateReport(p.report_path,local(p,o.target));
 if(op==='validate'){
  const file=local(p,str(o.file));
  const glb=inspectGLB(file);
  const check=o.budget?evaluate(glb,o.budget):null;
  if(o.expected_size){
   const {measure}=await import('./assets.mjs');
   const dimensions=await measure(p,file);
   const tolerance=bounded(o.tolerance??.002,0,100);
   return {glb,dimensions,...(check?{budget:check}:{}),passed:(check?.passed??true)&&vec(o.expected_size).every((n,i)=>Math.abs(n-dimensions[i])<=tolerance)};
  }
  return check?{...glb,passed:check.passed,budget:check}:glb;
 }
 if(['status','inspect','job'].includes(op))return session(o,p,async x=>{
   if(op==='job')return inspectJob(x.tool,str(o.id));
   if(op==='inspect')return inventory(x,o);
   return {workspace:x.status,blender:x.addon.blender_version,protocol:x.addon.protocol_version,scene:x.scene};
 },op==='inspect');
 if(op==='roundtrip'&&!o.file)invalid('roundtrip requires file');
 if(op==='export'&&o.file)invalid('Use roundtrip for a source GLB');
 if(op==='send'||op==='receive')return (await import('./assets.mjs'))[op](ctx,exchange);
 return exchange(p,o);
}
