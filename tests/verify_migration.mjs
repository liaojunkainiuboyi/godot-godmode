import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {Client,fixture,report,removeFixture,out} from './testkit.mjs';
import {sha} from '../lib/studio/util.mjs';
const project=fixture('extends Node\n');
const c=new Client(project),r={ok:false,checks:[]};
const call=(args,code)=>c.call('project',{op:'migrate',options:{dir:out,...args},timeout:90000},code);
const check=(name,b)=>{assert(b,name);r.checks.push(name)};
const config=path.join(project,'project.godot'),script=path.join(project,'main.gd');
try{
 r.server=(await c.init()).serverInfo;r.version=(await c.call('doctor')).version;
 await call({},'INVALID_ARGUMENT');check('Godot 4 input refused',true);
 fs.writeFileSync(config,'config_version=4\n[application]\nconfig/name="Migration Lab"\nrun/main_scene="res://main.tscn"\n');
 fs.writeFileSync(script,'extends Node\nexport var speed = 50\nfunc _ready():\n    print(speed)\n');
 fs.writeFileSync(path.join(project,'main.tscn'),'[gd_scene load_steps=2 format=2]\n[ext_resource path="res://main.gd" type="Script" id=1]\n[node name="Main" type="Node"]\nscript = ExtResource( 1 )\n');
 fs.writeFileSync(path.join(project,'.env'),'LOCAL_EXAMPLE=ignore');
 const cfgSha=sha(config),scriptSha=sha(script);
 await call({dir:project},'INVALID_ARGUMENT');
 const preview=await call({});r.preview=preview;
 check('preview invokes built-in validation without edits',!preview.applied_to_copy&&preview.source_unchanged&&sha(path.join(preview.project,'main.gd'))===scriptSha);
 check('private settings absent',!fs.existsSync(path.join(preview.project,'.env')));
 await call({apply:true,expected:'f'.repeat(64)},'CONFLICT');
 check('preflight fingerprint enforced',true);
 const real=await call({apply:true,expected:preview.source_sha256});r.clean=real;
 const converted=fs.readFileSync(path.join(real.project,'main.gd'),'utf8');
 check('copy uses Godot 4 syntax and a new project version',real.applied_to_copy&&real.config_version===5&&converted.includes('@export')&&real.change_count>=2);
 check('separate engine import and parser checks',real.checked===1&&real.import.clean&&real.checks[0].clean&&real.convert.clean);
 check('engine diagnostics preclude a clean preview verdict',real.passed===real.preview.clean&&real.concerns===0);
 check('source and inventory unchanged',sha(config)===cfgSha&&sha(script)===scriptSha&&real.source_unchanged);
 fs.writeFileSync(script,'extends Node\nfunc _ready():\n    yield(get_tree(), "idle_frame")\n');
 await call({apply:true,expected:preview.source_sha256},'CONFLICT');
 const risk=await call({apply:true});r.review=risk;
 check('legacy await risk survives engine conversion and is flagged',!risk.passed&&risk.warnings.some(v=>v.check==='SceneTree.process_frame'||v.check.includes('await')));
 r.ok=true;
}catch(e){r.error=e.stack;r.details=e.details;r.project=project;process.exitCode=1}
finally{await c.close();report('migration',r);if(r.ok)removeFixture(project);console.log(JSON.stringify({...r,preview:r.preview?.preview,clean:r.clean?.passed,review:r.review?.warnings}))}
