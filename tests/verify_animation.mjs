// Generate the three small calibration assets using Godot's supported scene exporter.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {Client,fixture,report,removeFixture,out} from './testkit.mjs';
import {godot} from '../lib/config.mjs';
import {exec,sha} from '../lib/studio/util.mjs';
import {importEnv} from '../lib/import-env.mjs';
import {engineClip,resolveClips} from '../lib/studio/animation.mjs';
const project=fixture('extends Node\n');
import {generator} from './calibration.mjs';
const script=path.join(project,'generate.gd');
fs.writeFileSync(script,generator);
const c=new Client(project);
const r={ok:false,started:new Date().toISOString(),checks:[]};
function check(label,value){assert(value,label);r.checks.push(label)}
const call=(options,expected,report_path)=>c.call('qa',{op:'animation',options,report_path,timeout:50000},expected);
try{
 const engine=godot({});
 const job=await exec(engine,['--headless','--path',project,'--script',script],{cwd:project,env:importEnv(engine),timeout:30000});
 check('Three GLBs exported by Godot '+job.log.slice(-170),job.exit===0&&['one','two','long'].every(name=>fs.existsSync(path.join(project,name+'.glb'))));
 await c.init();
 check('Godot punctuation normalization',engineClip('Drawer.01, left / right')==='Drawer_01_ left _ right'&&resolveClips(['A,B'],['A,B'],['A_B']).absent.length===0);
 check('Ambiguous normalized names are not guessed',resolveClips(['A.B'],['A.B','A,B'],['A_B','A_B2']).absent.length===1);
 const file='res://one.glb',before=sha(path.join(project,'one.glb'));
 const options={file,reference:file,samples:21,require_motion:true,strict_paths:true};
 const result=path.join(out,'animation-samples.json');
 const same=r.same=await call(options,undefined,result);
 check('Identity matches',same.passed&&same.comparison.checked===21&&same.comparison.different_samples===0);
 const raw=JSON.parse(fs.readFileSync(result));
 check('No endpoint-only false positive',same.candidate.moved===1&&Math.abs(raw.raw[0].samples[10][0][1]-1)<.00001&&raw.raw[0].samples.at(-1)[0][1]<.00001);
 const changed=r.changed=await call({...options,file:'res://two.glb'});
 check('Detect an intermediate path change',!changed.passed&&changed.comparison.first_difference.sample===1&&Math.abs(changed.comparison.maximum.origin-1)<.0001);
 const longer=r.longer=await call({...options,file:'res://long.glb'});
 check('Detect equal normalized poses with different durations',!longer.passed&&Math.abs(longer.comparison.duration_delta-1)<.0001);
 const loose=await call({...options,file:'res://long.glb',time_tolerance:1});
 check('Explicit time tolerance',loose.passed);
 const undersampled=await call({file,samples:2,require_motion:true});
 check('Evidence of motion required',!undersampled.passed&&!undersampled.candidate.moved);
 await call({file,samples:1},'INVALID_ARGUMENT');
 await call({file,imported:true},'INVALID_ARGUMENT');
 await call({file,clip:'Absent'},'ANIMATION_CHECK');
 check('Bounds, import and clip validation',true);
 const imported=await c.call('project',{op:'import',options:{embedded_glb:true},timeout:60000});
 const checkImport=await call({...options,imported:true});
 check('PackedScene parity',!imported.exit&&checkImport.passed&&checkImport.candidate.moved===1);
 check('Source intact',sha(path.join(project,'one.glb'))===before);
 r.ok=true;
}catch(e){r.error={stack:e.stack,details:e.details};console.error(JSON.stringify(r.error).slice(0,1450));process.exitCode=1}
finally{await c.close();r.finished=new Date().toISOString();report('animation',r);console.log(r.ok,r.checks.length);removeFixture(project)}
