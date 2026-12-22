// Read a verified GLB roundtrip manifest and independently check the accepted paths in Godot.
// node tests/verify_asset_set.mjs <manifest.json> <fresh destination> [1,2,3|all] [renderer]
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {receipt,sha,under} from '../lib/studio/util.mjs';
import {Client} from './testkit.mjs';
const [manifest,dir,subset='all',renderer='gl_compatibility']=process.argv.slice(2);
const d=JSON.parse(fs.readFileSync(manifest));
assert(d.ok&&path.isAbsolute(dir)&&!under(d.original,dir)&&!fs.existsSync(dir));
fs.mkdirSync(dir,{recursive:true});
const cases=d.rows.flatMap(row=>{
 const label='asset-'+String(row.index).padStart(3,'0');
 const ret={index:row.index,name:label,reference:row.file,file:row.delivered,before:row.original.sha256,
  after:row.guarded?row.original.sha256:row.candidate.sha256,guarded:row.guarded};
 const diagnostic={...ret,file:row.candidate.file,after:row.candidate.sha256,diagnostic:true,name:label+'-rejected'};
 return row.guarded?[ret,diagnostic]:[ret];
}).filter(row=>subset==='all'||subset.split(',').map(Number).includes(row.index));
assert(cases.length);
const c=new Client(d.original);
const r={ok:false,manifest,dir,manifest_sha256:sha(manifest),renderer,started:new Date().toISOString(),runs:[],details:[]};
const save=()=>receipt(path.join(dir,'results.json'),r);
try{
 r.server=(await c.init()).serverInfo;
 const size_px=384;
 for(let start=0;start<cases.length;start+=12){
  const batch=cases.slice(start,start+12);
  const pairs=batch.map(({name,file,reference})=>({name,file,reference}));
  const report_path=path.join(dir,'group-'+String(start+1).padStart(3,'0')+'.json');
  const summary=await c.call('review',{op:'asset_views',options:{dir,pairs,size_px,renderer,tolerance:12,max_diff_ratio:.01},timeout:230000,report_path});
  const doc=JSON.parse(fs.readFileSync(report_path));
  assert.equal(doc.shots,pairs.length*6);
  assert.equal(doc.comparisons,pairs.length*3);
  r.runs.push({report:report_path,sha256:sha(report_path),elapsed:summary.elapsed,engine:doc.engine,device:doc.device});
  for(const [i,item] of doc.items.entries()){
   const expected=batch[i];
   assert.equal(item.name,expected.name);
   assert.equal(item.reference.input.sha256,expected.before);
   assert.equal(item.candidate.input.sha256,expected.after);
   assert.equal(item.comparisons.length,3);
   const detail={...expected,report:report_path,passed:item.passed,empty:item.reference.shots.concat(item.candidate.shots).filter(x=>!x.visible).length,
    peak:Math.max(...item.comparisons.map(x=>x.diff_ratio??0)),changed:item.comparisons.reduce((s,d)=>s+(d.changed??0),0),
    pixels:item.comparisons.reduce((s,d)=>s+(d.pixels??0),0)};
   if(!detail.passed)console.log('CHECK',detail.name,detail.empty,detail.peak,detail.reference);
   r.details.push(detail);
  }
  save();
  console.log(start+1,batch.length,summary.passed,summary.peak_diff_ratio.toFixed(6),summary.blank,Math.round(summary.elapsed));
 }
 const delivered=r.details.filter(x=>!x.diagnostic);
 r.accepted=delivered.length;
 r.passed=delivered.filter(x=>x.passed).length;
 r.views=delivered.length*3;
 r.changed=delivered.reduce((s,x)=>s+x.changed,0);
 r.foreground=delivered.reduce((s,x)=>s+x.pixels,0);
 r.peak=Math.max(...delivered.map(x=>x.peak));
 r.all_identical=delivered.filter(x=>!x.changed).length;
 r.ok=r.details.length===cases.length&&r.passed===delivered.length;
 if(!r.ok)process.exitCode=1;
}catch(e){r.error={message:e.message,details:e.details,stack:e.stack};console.error(JSON.stringify(r.error).slice(0,1600));process.exitCode=1}
finally{await c.close();r.finished=new Date().toISOString();save();console.log('END',r.ok,r.passed,r.accepted,r.changed,r.foreground,r.peak)}