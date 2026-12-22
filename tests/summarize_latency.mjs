// Nearest-rank percentiles with no outlier removal. Input one SCORE log
// per boot. All runs must finish and pass before any ratios are published.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
const logs=process.argv.slice(2);
assert(logs.length>0&&new Set(logs.map(f=>fs.realpathSync(f))).size===logs.length);
const runs=[];
const native=logs[0].toLowerCase().endsWith('.json');
assert(logs.every(f=>f.toLowerCase().endsWith('.json')===native),'Use one environment and one read pattern per report');
let binaries;
function quantile(input){
 assert(input.length>0&&input.every(x=>Number.isFinite(x)&&x>=0));
 const rows=input.toSorted((a,b)=>a-b);
 const q=n=>rows[Math.ceil(rows.length*n)-1];
 return {count:rows.length,p50:q(.5),p95:q(.95),p99:q(.99),max:q(1)};
}
function summarize(rows){
 const summary={};
 for(const state of ['idle','overlap']){
  const values=rows.flatMap(r=>r[state]);
  for(const metric of ['ping','b',...(state==='overlap'?['a']:[])]){
   summary[state+'_'+metric]=quantile(values.map(row=>row[metric]));
  }
  if(state==='overlap'){
   summary.read_first=values.filter(x=>x.b_first).length;
   summary.correct=values.filter(x=>x.a_ticks===42&&x.b_ticks===0).length;
   assert.equal(summary.correct,values.length);
  }
 }
 return summary;
}
for(const file of logs){
 const bytes=fs.readFileSync(file);
 const text=bytes.toString('utf8');
 const record=native?JSON.parse(text.replace(/^\uFEFF/,'')):null;
 const rows=native?record.runs:text.split(/\r?\n/).filter(s=>s.startsWith('SCORE ')).map(s=>JSON.parse(s.slice(6)));
 const hostReads=Number((native?record.hostLog.join(' '):text).match(/GP_HOST_READS=(\d+)/)?.[1]);
 const engine=native?record.engine:text.match(/"engine":"\/g\/([^"]+)"/)?.[1];
 assert(engine&&(!runs.length||engine===runs[0].engine),'Mixing different engines');
 assert.equal(rows.length,2,file);
 if(native){
  assert(record.platform==='win32'&&record.ok&&record.pairs===30&&record.hostLog.length===1&&/^(?:AB|BA)$/.test(record.order),file);
  assert(rows.map(r=>r.name.startsWith('sunerpy/')?'B':'A').join('')===record.order);
  assert(['host','peer','godot'].every(k=>/^[0-9a-f]{64}$/.test(record.sha256[k])));
  if(!binaries)binaries=record.sha256;
  assert.deepEqual(record.sha256,binaries);
 }else {
  assert(text.includes('MATRIX_EXIT=0')&&text.includes('LINUX_TEST_FINISHED'),file);
  const files=Object.fromEntries([...text.matchAll(/^([a-f0-9]{64})\s+(\/[^\s]+)\s*$/gm)].map(m=>[m[2],m[1]]));
  const current={host:files['/gp/host'],peer:files['/sun/bin/godot-mcp'],godot:files['/g/'+engine],plugin:files['/gp/addons/godot_pipeline/runtime_bridge.gd'],worker:files['/gp/bin/godot-pipeline-mcp.mjs']};
  assert(Object.values(current).every(v=>v),'Missing guest hashes');
  if(!binaries)binaries=current;
  assert.deepEqual(current,binaries);
 }
 for(const r of rows)assert(r.overlap.every((x,i)=>x.b_observed===x.b_expected&&x.b_expected===r.overlap[0].b_expected+i&&x.b_ticks===0));
 assert(rows.every(r=>r.checks.every(x=>x.n===x.advanced&&x.paused&&x.duplicate_delta===0)));
 assert(rows.every(r=>r.ok&&r.checks.length===3&&r.idle.length===30&&r.overlap.length===30&&r.clean.length===2&&r.clean.every(Boolean)),file);
 assert(rows[0].name!==rows[1].name&&hostReads===130,file);
 runs.push({log:path.basename(file),engine,sha256:createHash('sha256').update(bytes).digest('hex'),hostReads,order:rows.map(r=>r.name),
  summary:Object.fromEntries(rows.map(row=>[row.name,summarize([row])])),samples:rows});
}
const product=runs[0].order.find(x=>x.startsWith('godot-pipeline '));
const peer=runs[0].order.find(x=>x.startsWith('sunerpy/'));
assert(product&&peer);
const entries=Object.fromEntries([product,peer].map(key=>[key,summarize(runs.map(r=>r.samples.find(x=>x.name===key)))]));
const gains={};
for(const k of ['overlap_ping','overlap_b','idle_ping','idle_b']){
 const diff=p=>+(100*(1-entries[product][k][p]/entries[peer][k][p])).toFixed(2);
 const wins=runs.filter(r=>r.summary[product][k].max<r.summary[peer][k].max).length;
 gains[k]={peak_reduction_pct:diff('max'),p95_reduction_pct:diff('p95'),p99_reduction_pct:diff('p99'),wins,rounds:runs.length};
}
console.log(JSON.stringify({ok:true,platform:native?'win32':'linux',workload:'advance_b_once_then_read',binaries,unit:'ms',percentile:'nearest rank',fps_cap:30,physics_hz:60,steps_a:42,entries,gains,runs},null,2));
