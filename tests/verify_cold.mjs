// Verify exit codes (a cache file alone is insufficient), cold/preloaded
// named resources, failed preview validation, and cross-version imports.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fixture,report,removeFixture} from './testkit.mjs';
import {root,godot} from '../lib/config.mjs';
import {importEnv} from '../lib/import-env.mjs';
import {execute} from '../lib/commands.mjs';

const engines=process.argv.length>2?process.argv.slice(2):[godot({})];
const r={ok:false,checks:[],runs:[]},initial=process.env.LOCALAPPDATA,profiles=new Map();
for(const exe of engines){
 const dir=fixture('extends Node\n');
 const row={engine:exe,ok:false};r.runs.push(row);
 try {
  const c=importEnv(exe);
  if(process.platform==='win32'){
   const before=profiles.get(exe);
   if(before)assert.equal(c.LOCALAPPDATA,before);
   else assert(![...profiles.values()].includes(c.LOCALAPPDATA));
   assert.equal(c.APPDATA,process.env.APPDATA);
   profiles.set(exe,c.LOCALAPPDATA);
  }
  fs.mkdirSync(path.join(dir,'src'));
  const actor='class_name ProbeNamedController\nextends RefCounted\nconst Helper = preload("helper.gd")\nvar movement := 42\n';
  fs.writeFileSync(path.join(dir,'src','actor.gd'),actor);
  fs.writeFileSync(path.join(dir,'src','cold.gd'),actor.replace('ProbeNamedController','ProbeColdController'));
  fs.writeFileSync(path.join(dir,'src','helper.gd'),'extends RefCounted\n');
  fs.copyFileSync(path.join(root,'addons','godot_pipeline','studio_files.gd'),path.join(dir,'studio_files.gd'));
  fs.copyFileSync(path.join(root,'tests','cache_probe.gd'),path.join(dir,'probe.gd'));
  const start=Date.now();
  const step=await execute('script.import',{godot:exe,project_path:dir,timeout:75000});
  row.import_ms=Date.now()-start;
  row.exit=step.exit;
  assert.equal(row.exit,0);
  assert.equal(step.diagnostics.length,0);
  assert(fs.statSync(path.join(dir,'.godot','global_script_class_cache.cfg')).size>0);
  const check=spawnSync(exe,['--headless','--path',dir,'-s','res://probe.gd'],{encoding:'utf8',windowsHide:true,timeout:45000});
  row.test=check.status;
  assert.equal(check.status,0,check.stderr);
  const json=check.stdout.match(/^CACHE_PROOF (.+)$/m)?.[1];
  assert(json,check.stderr);
  const proof=JSON.parse(json);
  assert(proof.ok&&proof.cached_value===42&&proof.cold_actual===42&&proof.unchanged_source&&proof.invalid_rejected&&proof.relative_preload&&proof.same_resource);
  assert.equal(proof.global_class,'ProbeNamedController');
  assert.equal(fs.readFileSync(path.join(dir,'src','actor.gd'),'utf8'),actor);
  assert.equal(process.env.LOCALAPPDATA,initial);
  row.proof=proof;
  row.ok=true;
  r.checks.push('fresh import and script preview '+proof.version);
 }catch(err){row.error=err.message;row.details=err.details;process.exitCode=1}
 finally{removeFixture(dir);console.log(JSON.stringify(row));report('cold',r)}
}
r.ok=r.runs.every(q=>q.ok);
r.distinct_caches=profiles.size;
report('cold',r);
