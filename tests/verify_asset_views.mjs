// Render known equal, moved, tinted and empty pairs without relying on artist assets.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {Client,fixture,out,report,removeFixture} from './testkit.mjs';
import {godot} from '../lib/config.mjs';
import {importEnv} from '../lib/import-env.mjs';
import {exec,sha} from '../lib/studio/util.mjs';
const project=fixture('extends Node\n');
const source=path.join(project,'calibrate.gd');
fs.writeFileSync(source,[
'extends SceneTree',
'func _initialize() -> void:',
'	for p in [["base",0.0,Color.RED],["blue",0.0,Color.BLUE],["moved",0.32,Color.RED],["away",10.0,Color.RED]]:',
'		var parent := Node3D.new()',
'		parent.name = "Stand"',
'		var child := MeshInstance3D.new()',
'		child.name = "Paint"',
'		child.position.x = p[1]',
'		parent.add_child(child)',
'		child.owner = parent',
'		var box := BoxMesh.new()',
'		box.size = Vector3(0.8,1.2,0.45)',
'		var mat := StandardMaterial3D.new()',
'		mat.albedo_color = p[2]',
'		box.material = mat',
'		child.mesh = box',
'		var doc := GLTFDocument.new()',
'		var state := GLTFState.new()',
'		var e := doc.append_from_scene(parent,state)',
'		if e == OK:',
'			e = doc.write_to_filesystem(state,"res://"+p[0]+".glb")',
'		parent.free()',
'		if e != OK:',
'			quit(1)',
'			return',
'	quit()'].join('\n')+'\n');
const c=new Client(project);
const r={ok:false,started:new Date().toISOString(),checks:[]};
function check(key,value){assert(value,key);r.checks.push(key)}
const dir=path.join(out,'asset-calibration');
const call=(options,expected,report_path)=>c.call('review',{op:'asset_views',options:{dir,size_px:176,...options},timeout:90000,report_path},expected);
try{
 const engine=godot({});
 const task=await exec(engine,['--headless','--path',project,'--script',source],{cwd:project,env:importEnv(engine)});
 const all=['base','moved','blue','away'].map(n=>path.join(project,n+'.glb'));
 check('Godot exports test data',!task.exit&&all.every(f=>fs.existsSync(f)));
 const originals=all.map(sha);
 await c.init();
 const file='res://base.glb';
 const pairs=['base','blue','moved','away'].map(name=>({name,file:'res://'+name+'.glb',reference:file}));
 const report_path=path.join(out,'asset-scenes.json');
 const got=await call({pairs,tolerance:0,max_diff_ratio:0},undefined,report_path);
 const data=JSON.parse(fs.readFileSync(report_path));
 r.latest=got.report;r.engine=got.engine;r.device=got.device;
 const [same,blue,moved,away]=data.items;
 check('Batch counts and full report',!got.passed&&got.truncated&&got.items.length===3&&got.comparisons===12&&got.shots===24&&data.items.length===4);
 check('Identical RGBA8 pixels',same.passed&&same.comparisons.every(d=>!d.changed&&d.pixels>2000&&d.ignored>0));
 check('PBR base color change',!blue.passed&&blue.comparisons.every(d=>d.diff_ratio>.85&&d.max_channel_delta>40));
 check('Fixed camera picks up translation',!moved.passed&&moved.comparisons.some(d=>d.diff_ratio>.15));
 check('Offscreen geometry cannot pass',!away.passed&&away.candidate.shots.some(s=>!s.visible));
 check('Shared reference bounds',JSON.stringify(moved.cameras)===JSON.stringify(same.cameras)&&moved.candidate.center[0]!==moved.reference.center[0]);
 check('Checksums for all captures',data.items.every(x=>x.comparisons.every(d=>d.diff_sha256===sha(d.diff_path))&&x.candidate.shots.every(s=>s.sha256===sha(s.file))));
 const solo=await call({file,views:[{direction:[0,1,0],focus:[0,0,0],name:'top',scale:.5}]});
 check('Vertical camera and zoom',solo.passed&&solo.comparisons===0&&solo.shots===1&&!solo.blank&&solo.items[0].candidate.shots[0].name==='top');
 const empty=await call({file:'res://away.glb',reference:file,max_diff_ratio:1,tolerance:255,views:[{name:'front',direction:[0,0,1]}]});
 check('Empty frame fails even with disabled difference limits',!empty.passed&&empty.blank===1);
 const invalid=async data=>call(data,'INVALID_ARGUMENT');
 await invalid({file,views:[{name:'foo',direction:[0,0,0]}]});
 await invalid({file,views:[{name:'../foo',direction:[0,0,1]}]});
 await invalid({file,pairs});
 await invalid({pairs:[pairs[0],pairs[0]]});
 await invalid({file,dir:project});
 await invalid({file,renderer:'unknown'});
 await invalid({file,size_px:2048});
 await invalid({file,extra:'x'});
 await invalid({file,views:[{name:'top',direction:[1,1,0],focus:[1,0,0]}]});
 await invalid({file,max_diff_ratio:-.1});
 check('Camera, destination, names, renderer, budgets and shape restricted',true);
 check('GLBs intact',originals.every((d,i)=>d===sha(all[i])));
 r.ok=true;
}catch(e){r.error={stack:e.stack,details:e.details};console.error(JSON.stringify(r.error).slice(0,2900));process.exitCode=1}
finally{await c.close();r.finished=new Date().toISOString();report('asset_views',r);console.log(r.ok,r.checks.length);removeFixture(project)}