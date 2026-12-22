import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {Client,fixture,report,removeFixture,out} from './testkit.mjs';
import {generator} from './calibration.mjs';
import {exec,sha} from '../lib/studio/util.mjs';
import {godot} from '../lib/config.mjs';
import {importEnv} from '../lib/import-env.mjs';
import {place} from '../lib/studio/assets.mjs';
const project=fixture('extends Node\n'),c=new Client(project);
const r={ok:false,started:new Date().toISOString(),checks:[]};
const check=(label,value)=>{assert(value,label);r.checks.push(label)};
const script=path.join(project,'batch.gd');
const program=generator
 .replace('obj.mesh=BoxMesh.new()',[
   'obj.mesh=BoxMesh.new()','var paint:=StandardMaterial3D.new()',
   'paint.albedo_color=Color.BLUE if params[0]=="long" else Color.RED',
   'obj.mesh.material=paint'].join('\n\t\t'))
 .replace('lib.add_animation("Move",clip)','lib.add_animation("Move",clip)\n\t\tlib.add_animation("MoveOther",clip.duplicate())');
fs.writeFileSync(script,program);
const dir=path.join(out,'paired');
const read=f=>JSON.parse(fs.readFileSync(f));
const call=(options,expected,report_path)=>c.call('blender',{op:'compare',options:{dir,...options},timeout:120000,report_path},expected);
try{
 const exe=godot({});
 const job=await exec(exe,['--headless','--path',project,'--script',script],{cwd:project,env:importEnv(exe),timeout:30000});
 const files=['one','two','long'].map(s=>path.join(project,s+'.glb'));
 check('Exported calibration inputs',job.exit===0&&files.every(f=>fs.existsSync(f)));
 const hashes=files.map(sha);
 const pair={name:'一致',reference:'res://one.glb',file:files[0],sha256:hashes[0].toUpperCase(),reference_sha256:hashes[0]};
 const changed={name:'motion',file:'res://two.glb',reference:files[0]};
 const tinted={name:'material',file:files[2],reference:files[0]};
 await c.init();
 const listing=()=>fs.existsSync(dir)?fs.readdirSync(dir).sort().join('\n'):null;
 const before=listing();
 for(const test of [
  {pairs:[pair],hierarchy:true},{pairs:[pair],hierarchy:'ignore'},
  {pairs:[]},{pairs:[pair],dir:project},{pairs:[pair,pair]},{pairs:[pair],file:files[2]},
  {pairs:[pair],pose_check:{clip:'Move'}},{pairs:[pair],pose_check:{samples:1}},
  {pairs:[pair],pose_check:{strict_paths:0}},{pairs:[pair],appearance_checks:[]},
  {pairs:[pair],appearance_checks:[{},{}]},{pairs:[pair],appearance_checks:[{renderer:'bogus'}]},
  {pairs:[pair],reject_changes:['typo']},{pairs:[{...pair,sha256:'123'}]},
  {pairs:[{...pair,automatic_fallback:true}]},
  {pairs:Array.from({length:100},(_,n)=>({...pair,name:'p'+n})),appearance_checks:[{size_px:1536}]}
 ])await call(test,'INVALID_ARGUMENT');
 await call({pairs:[{...pair,sha256:hashes[1]}]},'CONFLICT');
 await call({pairs:[pair,{...changed,reference_sha256:hashes[2]}]},'CONFLICT');
 check('18 invalid batches stopped before creating outputs',listing()===before);
 const only={reference:pair.reference,file:pair.file};
 await c.call('blender',{op:'compare',options:{...only,hierarchy:false}},'INVALID_ARGUMENT');
 for(const [op,options]of [['roundtrip',{dir,file:pair.file,hierarchy:'fast'}],['send',{dir,hierarchy:'ordered'}],['validate',{file:pair.file,hierarchy:'report'}]])
  await c.call('blender',{op,options},'INVALID_ARGUMENT');
 check('Unsupported hierarchy requests refused before any Blender job',true);
 const single=await c.call('blender',{op:'compare',options:{...only,hierarchy:'ordered'}});
 check('Single-file named node order passes',single.passed&&single.hierarchy.ordered_equal===true&&single.hierarchy.totals.reordered_parents===0);
 for(const hierarchy of ['report','paths','ordered']){
  const h=await call({pairs:[pair],hierarchy});
  check('Batch node order '+hierarchy,h.passed&&h.totals.hierarchy.checked===1&&h.totals.hierarchy.ordered===1&&h.items[0].hierarchy.passed);
 }
 // The following checks inject only a stale file digest or a missing proof.
 const fake={folder:dir,glb:{file:files[0],sha256:hashes[2]}},ctx={p:{project_path:project},o:{}};
 await assert.rejects(place(ctx,fake,new Map(),{}),e=>e.errorCode==='CONFLICT');
 await assert.rejects(place({...ctx,o:{hierarchy:'ordered'}},fake,new Map(),{}),e=>e.errorCode==='FIDELITY_LOSS');
 check('Absent hierarchy proof and mismatched export digest stop before staging',true);
 const mirror=path.join(out,'paired-full.json');
 const result=r.mixed=await call({pairs:[pair,changed,tinted],limit:2,reject_changes:['pbr_content'],
  pose_check:{samples:17,require_motion:true},appearance_checks:[{size_px:160,tolerance:0,max_diff_ratio:0}]},undefined,mirror);
 const full=read(result.report),[a,b,d]=full.records;
 check('Every declared pair received complete evidence',result.complete&&!result.passed&&result.totals.pairs===3&&result.totals.identical===1&&result.totals.structural===3&&result.totals.views===9);
 check('No hidden failures in bounded output',result.truncated&&result.items.length===2&&result.items.every(x=>!x.passed)&&result.failures.length===2);
 check('Matching pair passes structure, image, poses',a.passed&&a.appearance[0].passed&&a.poses.length===2&&a.poses.every(v=>v.passed));
 check('Mid-clip movement only',!b.passed&&b.failures.length===1&&b.failures[0]==='pose'&&b.poses.every(x=>x.maximum.origin>.99));
 check('Tint and duration mismatch',!d.passed&&['appearance','changes','pose'].every(k=>d.failures.includes(k))&&d.appearance[0].failed.length===3&&d.poses.every(v=>v.duration_delta>.99));
 check('All animation clips sampled',result.totals.animation_clips===6&&result.totals.pose_runs===6&&result.totals.channels_checked===102);
 check('Machine-checkable chain',sha(result.report)===result.report_sha256&&sha(mirror)===result.report_sha256&&
   [...full.proof,...full.records.flatMap(row=>[row.structure,...row.poses.map(v=>v.evidence)])].every(x=>sha(x.file)===x.sha256));
 const denied=await call({pairs:[pair],budget:{max_triangles:1}});
 check('Per-asset budget fails independently',!denied.passed&&denied.items[0].failures.join()==='budget'&&!denied.pose_check&&denied.totals.views===0);
 const ok=await call({pairs:[pair],reject_changes:['pbr_content','image_payloads'],pose_check:{samples:5},appearance_checks:[{size_px:144}]});
 check('Whole-batch approval',ok.complete&&ok.passed&&ok.totals.passed===1&&ok.totals.pose_runs===2&&ok.totals.views===3);
 fs.writeFileSync(path.join(project,'incomplete.glb'),'not a GLB');
 const bad=await call({pairs:[pair,{...changed,file:'res://incomplete.glb'}]});
 check('Corrupt input reported without losing valid neighbor',bad.complete&&!bad.passed&&bad.totals.invalid===1&&bad.totals.passed===1&&bad.items[0].failures.includes('invalid_glb'));
 check('Source files unchanged',files.every((f,i)=>hashes[i]===sha(f)));
 r.ok=true;
}catch(e){r.failure={stack:e.stack,code:e.errorCode,details:e.details};console.error(JSON.stringify(r.failure).slice(0,1450));process.exitCode=1}
finally{await c.close();r.finished=new Date().toISOString();report('batch_compare',r);console.log(r.ok,r.checks.length);removeFixture(project)}
