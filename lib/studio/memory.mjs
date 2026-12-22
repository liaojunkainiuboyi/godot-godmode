import fs from 'node:fs';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {checkCancelled,abortSignal} from '../requests.mjs';
import {fault,invalid} from '../config.mjs';
import {nint,privateFile,separateReport} from './util.mjs';
const fields='nodes orphans active_nodes resources objects static_bytes peak_static_bytes video_bytes texture_bytes buffer_bytes'.split(' ');
const isObject=x=>x&&typeof x==='object'&&!Array.isArray(x);
function baseline(o,p){
 let row=o.baseline;
 if(typeof row==='string'){
  if(!path.isAbsolute(row)||privateFile(row)||!row.toLowerCase().endsWith('.json'))invalid('Use a local snapshot JSON');
  const info=fs.lstatSync(row,{throwIfNoEntry:false});
  if(!info?.isFile()||info.size>16*1024*1024)invalid('Memory baseline not found or above 16 MiB');
  separateReport(p.report_path,row);
  try{row=JSON.parse(fs.readFileSync(row,'utf8').replace(/^\uFEFF/,''))}catch{invalid('Malformed memory baseline')}
 }
 if(!('baseline'in o))return;
 return validate(row?.snapshot??row);
}
function validate(row){
 if(!isObject(row)||typeof row.epoch!=='string'||!/^\d+-\d+$/.test(row.epoch)||!Number.isSafeInteger(row.pid)||typeof row.instance!=='string'||!Number.isFinite(row.tick_ms)
   ||!fields.every(k=>Number.isFinite(row.counts?.[k]))||!Array.isArray(row.orphans)||row.orphans.length>512
   ||!row.orphans.every(r=>isObject(r)&&typeof r.id==='string'&&/^-?\d+$/.test(r.id)&&typeof r.queued==='boolean'))invalid('Invalid memory snapshot');
 return row;
}
export async function run({p,o,live}){
 for(const key of Object.keys(o))if(!['baseline','samples','interval_ms','limit','detail','max_growth','max_retained'].includes(key))invalid('Unexpected option '+key);
 const samples=nint(o.samples??1,1,60),interval=nint(o.interval_ms??100,0,5000);
 const limit=nint(o.limit??128,1,512);
 if('detail'in o&&typeof o.detail!=='boolean')invalid('Use boolean detail');
 if((samples-1)*interval>45000||samples*limit>8192)invalid('Requested memory series is too large');
 if('max_retained'in o)nint(o.max_retained,0,512);
 if('max_growth'in o&&!isObject(o.max_growth))invalid('Use a counter to growth limit map');
 for(const [key,value] of Object.entries(o.max_growth??{})){
  if(!fields.includes(key))invalid('Unknown memory counter '+key);
  nint(value,0,Number.MAX_SAFE_INTEGER);
 }
 const prior=baseline(o,p);
 if((o.max_growth||'max_retained'in o)&&!prior&&samples===1)invalid('A growth budget requires a baseline or at least two samples');
 let first=prior;
 const rows=[];
 for(let i=0;i<samples;i++){
  checkCancelled();
  if(i&&interval)await delay(interval,undefined,{signal:abortSignal()});
  const now=validate(await live('runtime','review.memory',{limit,detail:o.detail??true}));
  first??=now;
  const prev=rows.at(-1)??first;
  if(now.epoch!==prev.epoch||now.instance!==prev.instance||now.pid!==prev.pid||now.tick_ms<prev.tick_ms)throw fault('INSTANCE_CHANGED','Choose a baseline from this running game');
  rows.push(now);
 }
 const snapshot=rows.at(-1),growth={},peak={},issues=[];
 for(const key of fields){
  growth[key]=snapshot.counts[key]-first.counts[key];
  peak[key]=Math.max(first.counts[key],...rows.map(r=>r.counts[key]));
  if(key in (o.max_growth??{})){
   if(!snapshot.debug&&['orphans','static_bytes','peak_static_bytes'].includes(key))issues.push({counter:key,reason:'Debug monitor unavailable'});
   else if(growth[key]>o.max_growth[key])issues.push({counter:key,actual:growth[key],limit:o.max_growth[key]});
  }
 }
 const series=prior?rows:rows.slice(1);
 const comparable=series.length>0&&[first,...series].every(r=>r.details&&!r.truncated);
 let orphan_delta=null;
 if(comparable){
  const old=new Set(first.orphans.map(x=>x.id)),end=new Set(snapshot.orphans.map(x=>x.id));
  const added=snapshot.orphans.filter(x=>!old.has(x.id)),removed=first.orphans.filter(x=>!end.has(x.id)).map(x=>x.id);
  const sets=series.map(x=>new Set(x.orphans.filter(y=>!y.queued).map(y=>y.id)));
  const retained=added.filter(x=>sets.every(s=>s.has(x.id)));
  orphan_delta={added,removed,retained,samples_present:series.length};
 }
 if('max_retained'in o){
  if(!comparable)issues.push({counter:'retained',reason:'Complete orphan IDs are required for every snapshot'});
  else if(orphan_delta.retained.length>o.max_retained)issues.push({counter:'retained',actual:orphan_delta.retained.length,limit:o.max_retained});
 }
 const summary={passed:!issues.length,format:'gp-memory-1',samples,elapsed_ms:snapshot.tick_ms-first.tick_ms,baseline_tick_ms:first.tick_ms,
  snapshot,growth,peak,issues,orphan_delta,scope:'Same process and launch only. Retained means new, unqueued IDs visible in all samples following the baseline. Growth alone does not prove a leak. VRAM may be unavailable on headless renderers.'};
 return {...summary,full_report:{...summary,baseline:prior,series:rows}};
}
