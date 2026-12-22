import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {report,fixture,removeFixture,Client} from './testkit.mjs';
import {under,sha} from '../lib/studio/util.mjs';
const run=promisify(execFile);
const file=path.resolve(process.argv[2]);
const parent=path.resolve(process.env.GP_RUNTIME_CACHE||os.tmpdir());
fs.mkdirSync(parent,{recursive:true});
const cache=fs.mkdtempSync(path.join(parent,'verify-'));
const project=fixture('extends Node\n');
const env={...process.env,GP_RUNTIME_CACHE:cache};
const pathKey=Object.keys(env).find(k=>k.toLowerCase()==='path')??'PATH';
env[pathKey]=path.dirname(file);
const exec=async(...args)=>JSON.parse((await run(file,args,{env,timeout:45000,windowsHide:true})).stdout);
const checks=[],proof=(label,v)=>{assert(v,label);checks.push(label)};
try{
 const starts=await Promise.all([exec('--self-check'),exec('--self-check'),exec('--self-check')]);
 const meta=starts[0];
 proof('three concurrent extractions share verified worker',starts.every(z=>z.ok&&z.embedded&&z.dir===meta.dir&&under(cache,z.node)));
 const selected=await exec('--project-path',project,'project','index','--options','{}');
 proof('native CLI without Node in path',selected.ok&&selected.summary.files===3);
 Object.assign(process.env,env,{GP_TEST_HOST:file});
 const c=new Client(project);
 try{
  const init=await c.init();const items=await c.request('tools/list');
  const graph=await c.call('project',{op:'index'});
  proof('MCP handshake and tool call',init.serverInfo.version===meta.version&&items.tools.length>=23&&graph.summary.nodes===1);
 }finally{await c.close()}
 const script=path.join(meta.dir,'lib','config.mjs'),original=fs.readFileSync(script);
 fs.appendFileSync(script,'\n// corruption check');
 await assert.rejects(()=>exec('--self-check'),e=>e.stderr.includes('integrity check failed'));
 checks.push('cache corruption refused before worker startup');
 fs.writeFileSync(script,original);
 proof('restored cache revalidated',(await exec('--self-check')).ok);
 fs.writeFileSync(path.join(meta.dir,'managed.local.json'),'{}');
 await assert.rejects(()=>exec('--self-check'),e=>e.stderr.includes('unexpected runtime entry'));
 checks.push('unlisted file refused');
 const r={ok:true,checks,file,sha256:sha(file),bytes:fs.statSync(file).size,worker:meta.worker};report('portable',r);console.log(JSON.stringify(r));
}finally{
 removeFixture(project);
 if(under(parent,cache)&&path.basename(cache).startsWith('verify-')&&!fs.lstatSync(cache).isSymbolicLink())fs.rmSync(cache,{recursive:true,maxRetries:4,retryDelay:150});
}
