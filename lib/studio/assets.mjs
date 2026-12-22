import {importEnv} from '../import-env.mjs';
import path from 'node:path';
import fs from 'node:fs';
import net from 'node:net';
import {once} from 'node:events';
import {root,godot,invalid,fault,endpoint,install,local,listRuntimeInstances} from '../config.mjs';
import {rpc} from '../bridge-client.mjs';
import {outsideRequest} from '../requests.mjs';
import {cloneProject,under,resource,exec,nint,vec,name,str,bounded,receipt,unique,projectPath,sha,hash,exists,list,ensureIdle} from './util.mjs';
import {commit,recover} from './journal.mjs';
import {inspectGLB} from './glb.mjs';
import {compareGLB,evaluate,missing} from './asset-policy.mjs';

export async function measure(p,file){
 const res=await exec(godot(p),['--headless','--path',p.project_path,'--script',path.join(root,'lib/studio/measure.gd'),'--',file,path.join(root,'addons/godot_pipeline/geometry.gd')],{timeout:p.timeout});
 const js=/PIPELINE_BOUNDS (\{[^\n]+\})/.exec(res.log);
 if(!js||res.exit!==0)throw fault('GODOT_BOUNDS','Could not evaluate GLB bounds',res.log.slice(-700));
 return JSON.parse(js[1]).size;
}
export async function ports(){
 const servers=Array.from({length:3},()=>net.createServer());
 try{
  for(const s of servers){s.listen(0,'127.0.0.1');await once(s,'listening')}
  const [lsp_port,dap_port,debug_port]=servers.map(s=>s.address().port);
  return {lsp_port,dap_port,debug_port};
 }finally{for(const s of servers)if(s.listening)s.close()}
}
function snapshot(p){
 return new Map(list(p.project_path,{project:true,skip:['.git','.godot','.svn','export_credentials.cfg','.env']}).map(f=>[resource(p,f),sha(f)]));
}
export async function receive(ctx,exchange){
 const {o,p,live}=ctx;
 str(o.path,'scene node path');
 const dir=unique(o.dir,'from-godot');
 if(under(p.project_path,dir))invalid('Output must be outside the project');
 const file=path.join(dir,name(o.label||'FromGodot')+'.glb');
 const godot_export=await live('editor','workshop.export_asset',{path:o.path,output:file,include_wrapper:!!o.include_wrapper,keep_transform:!!o.keep_transform});
 const evaluated=inspectGLB(file),source=godot_export.source?projectPath(p,godot_export.source):null;
 const original=source?inspectGLB(source):null;
 const loss=[];
 const structural=original?compareGLB(original,evaluated):undefined;
 if(original){
  for(const diff of structural.losses)if(!['images','skins','animations','morphs','extensions'].includes(diff.field))loss.push(diff.field);
  for(const diff of structural.losses)if(['animations','morphs'].includes(diff.field))loss.push(diff.field);
  if(evaluated.embedded_images<original.embedded_images)loss.push('embedded_images');
  if(evaluated.triangles!==original.triangles)loss.push('triangle_count');
  if(evaluated.skins<original.skins)loss.push('skins');
  if(evaluated.animations.length<original.animations.length&&!loss.includes('animations'))loss.push('animations');
  if(!loss.includes('morphs')&&evaluated.meshes.reduce((a,v)=>a+v.target_names.length,0)<original.meshes.reduce((a,v)=>a+v.target_names.length,0))loss.push('morphs');
  if(original.extensionsUsed.some(v=>!evaluated.extensionsUsed.includes(v)))loss.push('changed_extensions');
 }
 let incoming=file;
 if(original&&godot_export.matches_import&&o.evaluated!==true){
  incoming=path.join(dir,'preserved.glb');
  fs.copyFileSync(source,incoming,fs.constants.COPYFILE_EXCL);
  if(sha(incoming)!==original.sha256)throw fault('CONFLICT','Original GLB changed');
 }else if(loss.length&&o.allow_loss!==true){
  const report=receipt(path.join(dir,'differences.json'),{loss,evaluated,original,godot_export,structural});
  throw fault('FIDELITY_LOSS','Review GLB differences before importing evaluated geometry',{loss,report});
 }
 const manifest=inspectGLB(incoming);
 const result=await exchange(p,{...o,file:incoming},true);
 const r={godot_export,evaluated,structural,differences:loss,transfer:incoming===file?'evaluated':'verified_import_source',manifest,blender:result};
 r.report=receipt(path.join(dir,'receive.json'),r);
 return r;
}
// Optional EditorScenePostImport next to the target, so a clean checkout can
// reimport without this bridge. Do not replace user-authored importer hooks.
function flowConfig(p,target,flag){
 if(flag!==undefined&&typeof flag!=='boolean')invalid('map_anisotropy must be boolean');
 const file=projectPath(p,target),meta=file+'.import';
 const script=target.slice(0,-4)+'_gp_anisotropy.gd';
 const source=path.join(root,'lib/studio/anisotropy.gd');
 const text=exists(meta)?fs.readFileSync(meta,'utf8'):'';
 const entries=[...text.matchAll(/^[ \t]*import_script\/path[ \t]*=[ \t]*([^\r\n]*?)[ \t]*\r?$/gm)];
 const enabled=!!entries.length&&entries[0][1]===JSON.stringify(script);
 if(!flag&&!enabled)return null;
 if(enabled&&flag===false)throw fault('CONFLICT','A mapped import is already installed. Roll back the original transaction to disable it.');
 if(/["\\\x00-\x1f]/.test(script))invalid('Use a plain Godot resource path for the flow importer');
 if(text&&(entries.length!==1||!enabled&&!['""','null'].includes(entries[0][1])))throw fault('CONFLICT','Existing or unrecognized import script. Keep it, or use a new target.');
 const dest=projectPath(p,script);
 const uid=projectPath(p,script+'.uid');
 if((exists(dest)&&sha(dest)!==sha(source))||(!enabled&&(exists(dest)||exists(uid)))||(enabled&&!exists(dest)))
  throw fault('CONFLICT','Flow script changed, missing, or already in use. Choose another asset path.');
 return {script,source,enabled};
}
function attachFlow(settings,target){
 const file=target+'.import',prior=fs.readFileSync(file,'utf8');
 const line='import_script/path='+JSON.stringify(settings.script);
 const after=prior.replace(/^[ \t]*import_script\/path[ \t]*=[^\r\n]*/m,()=>line);
 if(after===prior&&!settings.enabled)throw fault('IMPORT_ERROR','Missing import script field');
 if(after!==prior)fs.writeFileSync(file,after);
 if(!settings.enabled)fs.copyFileSync(settings.source,target.slice(0,-4)+'_gp_anisotropy.gd',fs.constants.COPYFILE_EXCL);
}
function verifyFlow(flow,glb,asset){
 const mats=asset.meshes.flatMap(m=>m.materials);
 const seen=[];
 for(const source of glb.materials.filter(m=>m.anisotropy_strength>0)){
  const mapped=mats.filter(m=>m.name===source.name);
  if(!mapped.length||mapped.some(m=>!m.flow_size||m.flow_size.some(v=>v<1)||Math.abs(m.anisotropy-source.anisotropy_strength)>.0001))
   throw fault('PLACEMENT','Missing anisotropy on a reloaded material',{material:source.name});
  seen.push({name:source.name,surfaces:mapped.length,strength:source.anisotropy_strength,size:mapped[0].flow_size});
 }
 if(!seen.length)throw fault('PLACEMENT','No anisotropic material to verify');
 flow.materials=seen;
 flow.verified=true;
}
function setImport(dir,desired){
 const f=dir+'.import';
 if(!exists(f))return false;
 const before=fs.readFileSync(f,'utf8');
 const after=before.replace(/^meshes\/generate_lods=(true|false)/m,'meshes/generate_lods='+desired)
                   .replace(/^gltf\/embedded_image_handling=\d+/m,'gltf/embedded_image_handling=3');
 if(before===after)return false;
 fs.writeFileSync(f,after);
 return true;
}
export async function checkImport(call,p){
 // Godot 4.4's dummy texture backend can fail when it serializes a GLB
 // containing embedded textures. Select a renderer before the first scan,
 // and still reject every diagnostic instead of retrying a changed cache.
 const exe=godot(p);
 const version=await exec(exe,['--version'],{cwd:p.project_path,timeout:p.timeout});
 if(version.exit)throw fault('ENGINE_ERROR','Could not identify Godot for asset import');
 if(/^4\.4(?:\.|\b)/m.test(version.log)&&(process.platform!=='linux'||process.env.DISPLAY||process.env.WAYLAND_DISPLAY)){
  ensureIdle(p);
  const args=['--path',p.project_path,'--minimized','--audio-driver','Dummy','--rendering-method','gl_compatibility','--import'];
  const r=await exec(exe,args,{cwd:p.project_path,env:importEnv(exe),timeout:p.timeout,limit:33554432});
  if(r.exit||/^(?:SCRIPT |SHADER )?ERROR:/m.test(r.log))throw fault('IMPORT_ERROR','Godot 4.4 graphical import failed',{exit:r.exit,log:r.log.slice(-4000)});
  return {operation:'import',exit:r.exit,diagnostics:[],read_only:false,renderer:'gl_compatibility',reason:'Godot 4.4 embedded texture import'};
 }
 const r=await call('script.import');
 if(r.exit||r.diagnostics?.some(d=>/error/i.test(JSON.stringify(d))))throw fault('IMPORT_ERROR','Private Godot import failed',r);
 return r;
}
export async function send(ctx,exchange){
 const {o,p,base,execute}=ctx;
 const target=resource(p,projectPath(p,o.target));
 if(!target.endsWith('.glb')||target.startsWith('res://addons/')||target.split('/').length<4)invalid('Use a target GLB in a dedicated assets subdirectory');
 const dest=projectPath(p,target);
 if(o.file&&local(p,o.file).toLowerCase()===dest.toLowerCase())invalid('Keep the source GLB separate from the target');
 const scene=resource(p,projectPath(p,o.scene??str(fs.readFileSync(local(p,'project.godot'),'utf8').match(/^run\/main_scene="(res:\/\/.*?\.tscn)"/m)?.[1],'scene')));
 if(!scene.endsWith('.tscn')||!exists(projectPath(p,scene)))invalid('Expected an existing tscn scene');
 if(o.apply&&exists(dest)&&sha(dest)!==o.expected)throw fault('CONFLICT','Supply expected SHA-256 to replace GLB',{actual:sha(dest)});
 for(const k of ['pos','rot','scale'])if(k in o)vec(o[k]);
 if(o.scale?.some(n=>Math.abs(n)<0.00001))invalid('Invalid scale');
 for(const k of ['material','script'])if(o[k]&&!exists(projectPath(p,o[k])))invalid('Missing '+k);
 if(o.collision&&!['box','convex','trimesh','none'].includes(o.collision))invalid('Invalid collision');
 const flow=flowConfig(p,target,o.map_anisotropy);
 if(flow&&(o.material||o.verify===false))invalid('Map anisotropy with the imported materials and runtime verification');
 const node_name=name(o.node_name);
 if(node_name.includes('.'))invalid('Node names cannot contain a period');
 if(o.lod_bias!==undefined)bounded(o.lod_bias,.001,128);
 if(o.lod!==undefined&&typeof o.lod!=='boolean')invalid('lod must be boolean');
 if(under(p.project_path,str(o.dir,'output dir'))||path.resolve(o.dir)===path.resolve(p.project_path))invalid('Outputs must be outside the project');
 if(o.apply)ensureIdle(p);
 if(o.appearance_check!==undefined){
  if(!o.file)invalid('Use appearance_check with a standalone GLB source');
  (await import('./asset-views.mjs')).validate(o.appearance_check);
 }
 if(o.pose_check!==undefined){
  if(!o.file?.startsWith('res://')||o.animations===false||!o.pose_check||typeof o.pose_check!=='object'||Array.isArray(o.pose_check)
     ||Object.keys(o.pose_check).some(k=>!['clip','tolerance','time_tolerance','samples','require_motion','strict_paths'].includes(k)))invalid('Use pose_check with an animated res:// source and sampling options');
  if(!inspectGLB(projectPath(p,o.file)).animations.length)invalid('The source GLB has no animation');
 }
 const before=snapshot(p);
 const blender=await exchange(p,{...o,label:o.label||node_name});
 return place(ctx,blender,before,{target,scene,node_name});
}

// The active editor never owns the private tree. The only project writes are
// a hash-checked journal transaction after a real editor save and reload.
export async function place(ctx,blender,before,{target,scene,node_name}){
 const {p,base,execute,o}=ctx;
 const folder=blender.folder;
 const hierarchy=blender.structural?.hierarchy;
 if(o.hierarchy&&(!hierarchy?.passed||hierarchy.mode!==o.hierarchy))
  throw fault('FIDELITY_LOSS','Missing or failed hierarchy verification',{folder,hierarchy});
 const verifyInputs=()=>{
  if(!exists(blender.glb.file)||sha(blender.glb.file)!==blender.glb.sha256||
     o.file&&(!exists(local(p,o.file))||sha(local(p,o.file))!==blender.source_sha256))
   throw fault('CONFLICT','GLB changed after Blender verification',{folder});
 };
 verifyInputs();
 const quality=evaluate(blender.glb,o.budget);
 if(!quality.passed)throw fault('ASSET_BUDGET','Asset budget failed before staging',{folder,...quality});
 let appearance;
 if(o.appearance_check!==undefined){
  const {run}=await import('./asset-views.mjs');
  const rendered=await run({p,o:{...o.appearance_check,reference:o.file,file:blender.glb.file,dir:folder}});
  const row=rendered.items[0];
  if(row.reference.input.sha256!==blender.source_sha256||row.candidate.input.sha256!==blender.glb.sha256)
   throw fault('CONFLICT','GLB inputs changed during appearance check');
  appearance={passed:rendered.passed,report:rendered.report,comparisons:rendered.comparisons,blank:rendered.blank,
   peak_diff_ratio:rendered.peak_diff_ratio,failures:rendered.failures};
  if(!appearance.passed)throw fault('FIDELITY_LOSS','GLB render comparison failed before staging',appearance);
 }
 const dir=path.join(folder,'check-project');
 const stage=cloneProject(base,dir,true);
 const dest=projectPath(stage,target);
 const call=(method,args={})=>execute(method,{...stage,...args});
 const invoke=(method,options)=>rpc(stage,'editor','workshop.'+method,{options});
 const report=path.join(folder,'placement.json');
 const result={scene,target,folder,report,transfer:blender.transfer,budget:quality,appearance,hierarchy,job_id:blender.job_id,glb:blender.glb,blender_receipt:blender.receipt};
 const wanted=o.lod??true;
 let saved=false;
 try{
  const flow=flowConfig(p,target,o.map_anisotropy);
  const managed=[target,target+'.import',scene];
  if(flow){
   if(!blender.glb.materials.some(m=>m.anisotropy_strength>0))throw fault('INVALID_ARGUMENT','Expected a GLB containing KHR_materials_anisotropy with nonzero strength');
   managed.push(flow.script,flow.script+'.uid');
   result.flow={script:flow.script,sha256:sha(flow.source),reused:flow.enabled,verified:false};
  }
  install({...stage,with_runtime_autoload:true});
  const fresh=snapshot(stage);
  fs.mkdirSync(path.dirname(dest),{recursive:true});
  fs.copyFileSync(blender.glb.file,dest);
  if(sha(dest)!==blender.glb.sha256)throw fault('CONFLICT','Staged GLB differs from the verified export');
  // Prevent extraction collisions by authoring importer options before the first scan.
  if(!exists(dest+'.import')){
   fs.writeFileSync(dest+'.import','[remap]\n\nimporter="scene"\ntype="PackedScene"\n\n[params]\n\nmeshes/generate_lods='+wanted+'\ngltf/embedded_image_handling=3\n'+(flow?'import_script/path=""\n':''));
  }else setImport(dest,wanted);
  if(flow){
   const staged=flowConfig(stage,target,o.map_anisotropy);
   if(!staged||staged.enabled!==flow.enabled||staged.script!==flow.script)throw fault('CONFLICT','Import settings changed during staging');
   attachFlow(staged,dest);
  }
  result.import=await checkImport(call,stage);
  if(setImport(dest,wanted))result.reimport=await checkImport(call,stage);
  if(!exists(dest+'.import'))throw fault('IMPORT_ERROR','Missing import metadata');
  const meta=fs.readFileSync(dest+'.import','utf8');
  result.lod=meta.includes('meshes/generate_lods=true');
  if(result.lod!==wanted||meta.includes('valid=false'))throw fault('IMPORT_ERROR','Unexpected import flags');
  if(o.pose_check){
   const {run}=await import('./animation.mjs');
   const {full_report,...poses}=await run({p:stage,o:{reference:o.file,file:target,imported:true,strict_paths:true,...o.pose_check}});
   result.poses={...poses,report:receipt(path.join(folder,'poses.json'),full_report)};
   if(poses.inputs[0].sha256!==blender.source_sha256||poses.inputs[1].sha256!==blender.glb.sha256)throw fault('CONFLICT','Pose inputs changed during import');
   if(!poses.passed)throw fault('FIDELITY_LOSS','Animation pose check failed before editing the scene',result.poses);
  }
  const ep=await ports();
  await call('editor.launch',{wait:true,...ep});
  await call('editor.open_scene',{path:scene});
  const params={file:target,node_name,apply:true};
  for(const k of ['parent','pos','rot','scale','replace','material','script','collision','lod_bias'])if(o[k]!==undefined)params[k]=o[k];
  result.placement=await invoke('install_asset',params);
  if(!result.placement.applied)throw fault('PLACEMENT','Failed to install GLB');
  result.undo=await call('editor.undo');
  result.redo=await call('editor.redo');
  const sceneFile=projectPath(stage,scene);
  result.save=await call('editor.save_scene');
  saved=true;
  await call('editor.quit');
  if(!fs.readFileSync(sceneFile,'utf8').includes(target))throw fault('PLACEMENT','Saved scene lacks the GLB');
  if(o.verify!==false){
   await call('runtime.launch',{headless:true,wait:true,scene,instance:'assetcheck'});
   result.runtime=await rpc({...stage,instance:'assetcheck'},'runtime','world.asset',{options:{path:result.placement.path,require_collision:o.collision!=='none',expected_meshes:result.placement.meshes.length}});
   if(!result.runtime.passed)throw fault('PLACEMENT','Saved scene failed runtime checks',result.runtime);
   if(flow)verifyFlow(result.flow,blender.glb,result.runtime);
   const runtime=result.runtime;
   const actual=runtime.meshes.flatMap(m=>m.morphs??[]).sort();
   const exported=blender.glb.meshes.flatMap(m=>m.target_names).sort();
   const bones=(runtime.skeletons??[]).flatMap(s=>s.bones);
   const clips=(runtime.animations??[]).flatMap(a=>a.clips);
   const absent=missing(o.budget?.required_morphs??[],actual);
   const missingBones=missing(o.budget?.required_bones??[],bones);
   const {resolveClips}=await import('./animation.mjs');
   const {absent:missingClips,pairs:clip_names}=resolveClips(o.budget?.required_animations??[],blender.glb.animations,clips);
   const missingTargets=missing(exported,actual);
   const valid=!(absent.length||missingTargets.length||missingClips.length||missingBones.length||o.budget?.require_skin&&!bones.length);
   result.runtime_attributes={passed:valid,actual,exported,missingTargets,missingBones,missingClips,clip_names,bones: bones.length,clips};
   if(!valid)throw fault('FIDELITY_LOSS','Godot runtime does not expose one or more expected morphs, animation clips or bones',result.runtime_attributes);
   await call('runtime.stop',{instance:'assetcheck'});
  }
  const after=snapshot(stage);
  verifyInputs();
  if(after.get(target)!==blender.glb.sha256)throw fault('CONFLICT','GLB changed during Godot staging');
  if(flow){
   if(after.get(flow.script)!==result.flow.sha256||!after.has(flow.script+'.uid'))throw fault('IMPORT_ERROR','Importer or its UID was not included');
   for(const key of managed)if(fresh.get(key)!==before.get(key)||before.get(key)!==(exists(projectPath(p,key))?sha(projectPath(p,key)):undefined))throw fault('CONFLICT','Asset dependency changed: '+key);
  }
  const plan=[];
  for(const [key,digest] of after){
   if(digest===fresh.get(key))continue;
   if(!managed.includes(key)){
    if(key.startsWith(target.slice(0,target.lastIndexOf('/')+1)))throw fault('IMPORT_ERROR','Unexpected extracted dependency: '+key);
    continue;
   }
   if(before.get(key)!==fresh.get(key))throw fault('CONFLICT','Snapshot changed before copy: '+key);
   if(key===scene&&o.save===false)continue;
   const data=fs.readFileSync(projectPath(stage,key));
   if(hash(data)!==digest)throw fault('CONFLICT','Staged file changed before commit: '+key);
   plan.push({path:key,expected:before.get(key)??null,data});
  }
  if(o.apply&&exists(projectPath(p,target))&&before.get(target)!==o.expected)throw fault('CONFLICT','Target changed during export');
  result.transaction=commit(p,plan,{label:'Blender '+node_name,apply:o.apply});
  result.applied=result.transaction.applied;
  result.scene_saved=result.applied&&o.save!==false;
  if(result.applied){
   receipt(report,result);
   try{
    result.target_import=await checkImport(ctx.call,p);
    for(const x of result.transaction.files){
     if(x.after!==sha(projectPath(p,x.path)))throw fault('CONFLICT','Import changed the journaled file '+x.path);
    }
    const source=fs.readFileSync(projectPath(p,target+'.import'),'utf8');
    const cache=/^path="(res:\/\/\.godot\/imported\/[^"]+)"/m.exec(source)?.[1];
    if(!cache||!exists(projectPath(p,cache,true)))throw fault('IMPORT_ERROR','Imported scene cache missing');
    result.cache=cache;
   }catch(e){
    try{result.rollback=recover(p,{id:result.transaction.id,apply:true},true)}
    catch(reason){result.recovery_error=reason.message}
    throw e;
   }
  }
  result.verified=!!result.runtime?.passed;
  receipt(report,result);
  return result;
 }catch(e){
  receipt(report,{...result,error:e.message,details:e.details});
  throw fault(e.errorCode||'PLACEMENT',e.message,{report,cause:e.details});
 }finally{
  await outsideRequest(async()=>{
   if(endpoint({...stage,instance:'assetcheck'},'runtime'))await call('runtime.stop',{instance:'assetcheck'}).catch(()=>{});
   if(endpoint(stage,'editor')){
    const status=await call('editor.status').catch(()=>null);
    if(status&&!saved&&status.unsaved_scenes?.length===1&&status.scene===scene&&result.placement?.applied)await call('editor.undo').catch(()=>{});
    await call('editor.quit').catch(()=>{});
   }
   if(!o.keep_stage&&!endpoint(stage,'editor')&&!listRuntimeInstances(stage).length&&path.dirname(path.resolve(dir))===path.resolve(folder)&&path.basename(dir)==='check-project'&&!fs.lstatSync(dir).isSymbolicLink())fs.rmSync(dir,{force:true,recursive:true,maxRetries:4});
  });
 }
}
