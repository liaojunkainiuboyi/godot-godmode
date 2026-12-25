// One invocation, no daemon. Each child emits an independent JSON report.
// Tiers:
//   --search  : search quality, discovery, fallback, protocol and HTTP
//   --smoke   : fast 5-suite verification (zero extra SDK/export-template deps)
//   (default) : full self-contained suites
//   --managed : C# / OmniSharp / NetCoreDbg suite
//   --all     : full + managed
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import path from 'node:path';
import fs from 'node:fs';
import {root,atomic,readJSON} from '../lib/config.mjs';
const choices=new Set(process.argv.slice(2));
for(const key of choices)if(!['--search','--smoke','--managed','--local','--all'].includes(key))throw Error('Unknown option '+key);
if(choices.has('--search')&&choices.size>1)throw Error('Use --search alone');
const searchOnly=choices.has('--search');
const selected=flag=>choices.has(flag)||choices.has('--all');
const smokeOnly=choices.has('--smoke')&&!choices.has('--local')&&!choices.has('--all');
const base=!smokeOnly&&(!choices.size||selected('--local'));
const smoke=['search','modern','runtime','editor','multi_and_reload'];
const full=['guidance','search_quality','fallback','matrix','cold','docs','migration','modern','search','trace','multiplayer','input_spaces','ui','audio','memory','animation','asset_views','batch_compare','hierarchy','node_query','live_nodes','interop','web','spatial','lifecycle','transport','physics','runtime','editor','playtest','resources','debug','protocol','studio','workshop','http','headless_editor','embedded','direct_studio','frameworks','multi_and_reload'];
const tests=searchOnly?['search_quality','search','fallback','guidance','protocol','http']:[...(smokeOnly?smoke:base?full:[]), ...(selected('--managed')?['managed']:[])];
const names={matrix:'matrix-'+process.platform,editor:'editor_extra',runtime:'runtime_extra'};
const r={ok:false,tier:searchOnly?'search':smokeOnly?'smoke':selected('--all')?'all':selected('--managed')&&!base?'managed':'full',started:new Date().toISOString(),planned:tests,platform:process.platform,node:process.version,runs:[]};
const out=path.join(root,'tests','out');
fs.mkdirSync(out,{recursive:true});
const save=()=>atomic(path.join(out,searchOnly?'suite-search.json':'suite.json'),JSON.stringify(r,null,2)+'\n');
save();
for(const name of tests){
  const result=path.join(out,(names[name]||name)+'.json');
  const before=fs.statSync(result,{throwIfNoEntry:false})?.mtimeMs;
  const started=Date.now();
  const child=spawn(process.execPath,[path.join(root,'tests','verify_'+name+'.mjs')],{
    cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe']});
  let tail='';
  for(const stream of [child.stdout,child.stderr]){
    stream.setEncoding('utf8');stream.on('data',x=>{tail=(tail+x).slice(-4000);});
  }
  const [exit]=await once(child,'exit');
  const data=readJSON(result);
  const row={name,result,exit,ok:exit===0&&data?.ok===true&&fs.statSync(result)?.mtimeMs!==before,
    checks:data?.checks?.length,elapsed_ms:Date.now()-started};
  r.runs.push(row);
  console.log(JSON.stringify(row));
  save();
  if(!row.ok){console.error(tail);process.exitCode=1;break;}
}
r.finished=new Date().toISOString();
r.ok=r.runs.length===tests.length&&r.runs.every(row=>row.ok);
save();
