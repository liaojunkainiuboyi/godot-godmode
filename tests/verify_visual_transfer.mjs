// Explicit no-edit transport only. Refused exports remain in the review directory.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {Client} from './testkit.mjs';
import {unique,under,cloneProject,exists,sha,receipt} from '../lib/studio/util.mjs';
const [source,master,proofRoot,dir,portText,pidText,subset='all']=process.argv.slice(2);
const port=Number(portText),blender_pid=Number(pidText);
assert([source,master,proofRoot,dir].every(path.isAbsolute)&&!under(source,dir)&&port>=9876&&port<65536&&blender_pid>1);
const read=f=>JSON.parse(fs.readFileSync(f,'utf8'));
const base=read(master),proof=read(path.join(proofRoot,'results.json'));
assert.equal(proof.manifest_sha256,sha(master));
assert.equal(base.original,source);
assert.equal(proof.details.filter(q=>!q.diagnostic).length,84);
const blocked=proof.details.filter(x=>!x.passed&&!x.diagnostic&&(subset==='all'||subset.split(',').map(Number).includes(x.index)));
assert(blocked.length>0&&blocked.length<=12,'Use after checking the rejected views');
const lab=unique(dir,'appearance'),project=path.join(lab,'project');
const r={ok:false,lab,project,source,master,proofRoot,checks:[],entries:[],started:new Date().toISOString()};
const save=()=>receipt(path.join(lab,'transfer.json'),r);
const check=(msg,test)=>{assert(test,msg);r.checks.push(msg);save();console.log('PASS',msg)};
cloneProject({project_path:source},project,true);
const scene='res://pipeline_content_studio.tscn',sceneFile=path.join(project,scene.slice(6));
fs.writeFileSync(sceneFile,'[gd_scene format=3]\n[node name="IsolatedAsset" type="Node3D"]\n',{flag:'wx'});
const c=new Client(project);
const call=(group,op,options,expected)=>c.call(group,{op,options,timeout:250000,report_path:path.join(lab,op+'-'+r.checks.length+'.json')},expected);
const blender=(op,options={},expect)=>call('blender',op,{port,blender_pid,...options},expect);
try{
 await c.init();const start=await blender('status');
 check('Private Blender port and PID',start.workspace.may_write&&!start.workspace.modal&&start.workspace.pid===blender_pid);
 const prev=await call('project','bridge',{});
 await call('project','bridge',{action:'install',apply:true,expected:prev.digest,with_runtime_autoload:true});
 check('Prepared Godot project copy',!(await call('project','import',{embedded_glb:true})).exit);
 for(const entry of blocked){
  const org=base.rows[entry.index-1],name='Model'+String(entry.index).padStart(3,'0');
  assert.equal(org.file,entry.reference);assert.equal(org.original.sha256,entry.before);assert.equal(org.candidate.sha256,entry.after);
  const rendered=read(entry.report),raw=rendered.items.find(t=>t.name===entry.name);
  check(name+' original threshold missed',!raw.passed&&raw.reference.input.sha256===entry.before&&raw.candidate.input.sha256===entry.after);
  const file=entry.reference,src=path.join(source,file.slice(6)),target='res://verified_content/imports/'+name+'.glb',dest=path.join(project,target.slice(6));
  const before=sha(sceneFile);
  const appearance_check={renderer:proof.renderer,tolerance:12,max_diff_ratio:.01,size_px:384};
  const args={dir:lab,file,scene,target,node_name:name,collision:'none',lod:false,appearance_check,verify:true,apply:true,save:true};
  const row={index:entry.index,name,file,target,sha256:entry.before,prior:entry.report};
  r.entries.push(row);save();
  const fail=await blender('send',{...args,label:name+'Export'},'FIDELITY_LOSS');
  row.refused=fail.details;
  check(name+' direct send gate stopped scene edit',row.refused.failures>0&&row.refused.report&&exists(row.refused.report)&&!exists(dest)&&sha(sceneFile)===before);
  const preserved=await blender('send',{...args,label:name+'Verified',preserve_source:true,preview:true,blend_copy:true,budget:{require_normals:true,min_images:org.original.embedded_images,max_triangles:org.original.triangles}});
  const exchange=read(preserved.blender_receipt);
  row.proof=preserved.report;row.receipt=preserved.blender_receipt;row.appearance=preserved.appearance;
  row.accepted=preserved.glb.file;row.actual=dest;row.job=preserved.job_id;row.folder=preserved.folder;
  check(name+' Blender import only, stage restored',preserved.transfer==='verified_import_source'&&exchange.operators['import_scene.gltf']&&!exchange.operators['export_scene.gltf']&&exchange.mcp_validated&&exchange.scene.gui&&exchange.scene.restored&&exchange.scene.released_stage);
  check(name+' hashes match on both sides',[src,org.original.file,preserved.glb.file,dest].every(t=>sha(t)===entry.before));
  check(name+' saved, reopened and verified in engine',preserved.verified&&preserved.scene_saved&&preserved.runtime.passed&&preserved.applied&&preserved.runtime_attributes.passed&&sha(sceneFile)!==before);
  check(name+' image equality',preserved.appearance.passed&&preserved.appearance.comparisons===3&&preserved.appearance.peak_diff_ratio===0&&!preserved.appearance.blank);
  check(name+' artist handoff',['source.blend','front.png','rear.png','detail.png'].every(t=>exists(path.join(preserved.folder,t))));
  row.ok=true;save();
 }
 const s=await blender('status');
 check('Blender restored after all jobs',s.workspace.may_write&&!s.workspace.pending&&!s.workspace.executing&&s.workspace.instance===start.workspace.instance&&s.workspace.generation===start.workspace.generation);
 r.ok=r.entries.every(x=>x.ok)&&r.entries.length===blocked.length;
}catch(e){r.error={code:e.errorCode,stack:e.stack,details:e.details};console.error(JSON.stringify(r.error).slice(0,1420));process.exitCode=1}
finally{await c.close();r.finished=new Date().toISOString();save();console.log('END',r.ok,r.entries.length,r.checks.length)}