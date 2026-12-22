import {separateReport} from './util.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {isDeepStrictEqual} from 'node:util';
import {atomic,readJSON,invalid,fault,godot} from '../config.mjs';
import {digest} from '../engines.mjs';
import {exec,unique,exists,str,nint} from './util.mjs';

const pending=new Map();
let memo;
function shape(db){
 return db?.header?.version_major===4&&typeof db.header.version_full_name==='string'&&Array.isArray(db.classes)&&db.classes.length>0&&Array.isArray(db.builtin_classes);
}
const version=db=>db.header.version_full_name;
const types=db=>[...db.classes,...db.builtin_classes];
async function dump(p,engine,file,rich){
 const dir=unique(path.dirname(file),'dump');
 try{
  const res=await exec(engine,['--headless',rich?'--dump-extension-api-with-docs':'--dump-extension-api'],{cwd:dir,timeout:p.timeout});
  const src=path.join(dir,'extension_api.json'),db=readJSON(src);
  if(res.exit||!shape(db)||rich&&!db.classes.some(c=>c.description))throw fault('API_DUMP','Engine failed to emit the requested extension API',res.log.slice(-600));
  atomic(file,fs.readFileSync(src));
 }finally{fs.rmSync(dir,{recursive:true,force:true,maxRetries:3})}
}
export async function database({p,o},rich=false){
 const engine=godot(p);
 if(!exists(engine))invalid('Godot executable not found');
 if('refresh'in o&&typeof o.refresh!=='boolean')invalid('refresh must be boolean');
 const peer=engine.replace(/_console\.exe$/i,'.exe');
 const id=digest(exists(peer)?peer:engine);
 const cache=path.join(process.env.GP_ENGINE_CACHE||process.env.GP_RUNTIME_CACHE||os.tmpdir(),'gp-classdb');
 const file=path.join(cache,(rich?'doc-':'api-')+id+'.json');
 separateReport(p.report_path,file,peer,engine);
 // A fresh read verifies the file identity. Cache at most one parsed release.
 const key=()=>{
  const stat=fs.statSync(file,{throwIfNoEntry:false,bigint:true});
  return stat?.isFile()?[file,stat.size,stat.ino,stat.mtimeNs,stat.ctimeNs].join(':'):null;
 };
 let k=key();
 if(k&&memo?.key===k&&!o.refresh)return {file,db:memo.db,id};
 let db=k&&!o.refresh?readJSON(file):null;
 if(!shape(db)){
  if(!pending.has(file))pending.set(file,dump(p,engine,file,rich).finally(()=>pending.delete(file)));
  await pending.get(file);
  k=key();db=readJSON(file);
 }
 if(!shape(db))throw fault('API_DUMP','Invalid ClassDB cache');
 memo={key:k,db};
 return {file,db,id};
}
const kinds={methods:'method',properties:'property',signals:'signal',enums:'enum',constants:'constant',members:'field',operators:'operator'};
function args(m){
 return (m.arguments??[]).map(x=>x.name+': '+x.type+(x.default_value!==undefined?' = '+x.default_value:'')).concat(m.is_vararg?['...']:[]).join(', ');
}
function signature(c,m,kind){
 const full=c.name+'.'+m.name;
 if(kind==='method'||kind==='signal')return (m.is_static?'static ':'')+full+'('+args(m)+')'+(kind==='method'?' -> '+(m.return_value?.type??m.return_type??'void'):'');
 if(kind==='operator')return full+' '+(m.right_type??'')+' -> '+m.return_type;
 if(kind==='enum')return full+' { '+(m.values??[]).map(x=>x.name+'='+x.value).join(', ')+' }';
 return full+(m.type?': '+m.type:'')+(m.value!==undefined?' = '+m.value:'');
}
function* rows(c){
 yield {kind:'class',owner:c.name,name:c.name,signature:c.name+(c.inherits?' extends '+c.inherits:''),brief:c.brief_description||'',body:c.description||''};
 for(const [key,kind] of Object.entries(kinds))for(const m of c[key]??[]){
  yield {kind,owner:c.name,name:m.name,signature:signature(c,m,kind),body:m.description||'',...(kind==='property'?{getter:m.getter,setter:m.setter}:{})};
 }
}
function validate(o,keys){
 if(Object.keys(o).some(k=>!keys.split(' ').includes(k)))invalid('Choose fields from '+keys);
 for(const k of ['class','query','member'])if(k in o&&str(o[k],k).length>200)invalid('Shorten '+k);
 if('kind'in o&&!['class',...Object.values(kinds)].includes(o.kind))invalid('Unknown API member kind');
 if('inherit'in o&&typeof o.inherit!=='boolean')invalid('inherit must be boolean');
}
export async function docs(ctx){
 const {o}=ctx;
 validate(o,'class query member kind limit inherit refresh');
 if(!o.class&&!o.query&&!o.member)invalid('Choose class, member or query');
 const {db,file,id}=await database(ctx,true),index=new Map(types(db).map(c=>[c.name,c])),lineage=[];
 if(o.class){
  let cl=index.get(o.class);if(!cl)invalid('Unknown class '+o.class);
  while(cl&&!lineage.includes(cl.name)){lineage.push(cl.name);cl=o.inherit===false?null:index.get(cl.inherits)}
 }
 const list=o.class?lineage.map(key=>index.get(key)):index.values();
 const terms=o.query?.toLowerCase().trim().split(/\s+/)??[],limit=nint(o.limit??12,1,100);
 const results=[];
 for(const cl of list)for(const row of rows(cl)){
  if(o.kind&&row.kind!==o.kind||o.member&&o.member!==row.name)continue;
  const name=row.name.toLowerCase(),fqn=(row.owner+'.'+row.name).toLowerCase();
  const corpus=[row.signature,row.brief,row.body].join(' ').toLowerCase();
  if(!terms.every(t=>corpus.includes(t)))continue;
  const score=terms.reduce((n,t)=>n+(t===name||t===fqn?100:t===row.owner.toLowerCase()?50:name.startsWith(t)?40:name.includes(t)?20:1),0)
   +(row.kind==='class'?5:0)+(o.class===row.owner?2:0);
  results.push({...row,score});
 }
 results.sort((a,b)=>b.score-a.score||a.owner.localeCompare(b.owner)||a.name.localeCompare(b.name));
 const items=results.slice(0,limit).map(({body,score,signature,...row})=>({...row,signature:signature.slice(0,2500),description:body.slice(0,1800),truncated:body.length>1800||signature.length>2500}));
 return {engine:version(db),engine_sha256:id,cache:file,lineage,source:'Local Godot GDExtension API with docs',count:results.length,items,truncated:items.length<results.length};
}
function catalog(db,o){
 if(!shape(db)||types(db).length>20000)invalid('Expected a Godot 4 extension API JSON');
 const result=new Map();
 for(const c of types(db)){
  if(!c||typeof c.name!=='string')invalid('Expected named API classes');
  if(o.class&&c.name!==o.class)continue;
  for(const row of rows(c)){
   if(o.kind&&row.kind!==o.kind||o.query&&!(row.owner+'.'+row.name).toLowerCase().includes(o.query.toLowerCase()))continue;
   // Operators can be overloaded. Compare the whole set, without relying
   // on documentation text, serialized order, or per-engine method hashes.
   const key=[row.owner,row.kind,row.name].join('\0');
   if(!result.has(key))result.set(key,{owner:row.owner,kind:row.kind,name:row.name,signatures:[]});
   result.get(key).signatures.push(row.signature+(row.getter?' get '+row.getter:'')+(row.setter?' set '+row.setter:''));
  }
 }
 for(const row of result.values())row.signatures.sort();
 return result;
}
export async function apiDiff(ctx){
 const {p,o}=ctx;
 validate(o,'before class kind query limit refresh');
 const input=str(o.before,'prior ClassDB JSON');
 if(!path.isAbsolute(input)||!input.toLowerCase().endsWith('.json')||!fs.lstatSync(input,{throwIfNoEntry:false})?.isFile()||fs.statSync(input).size>64*1024**2)invalid('Use an absolute API dump JSON, maximum 64 MiB');
 separateReport(p.report_path,input);
 const previous=readJSON(input);
 let before;
 try{before=catalog(previous,o)}catch{invalid('Invalid Godot 4 extension API dump')}
 const {db,file}=await database(ctx),after=catalog(db,o);
 if(o.class&&!before.size&&!after.size)invalid('No matching API members in either release');
 const summary={added:0,removed:0,changed:0,unchanged:0},items=[];
 for(const key of new Set([...before.keys(),...after.keys()])){
  const old=before.get(key),current=after.get(key);
  const action=!old?'added':!current?'removed':isDeepStrictEqual(old.signatures,current.signatures)?'unchanged':'changed';
  summary[action]++;
  if(action==='unchanged')continue;
  const {owner,kind,name}=current??old;
  items.push({action,owner,kind,name,before:old?.signatures,after:current?.signatures});
 }
 const priority={removed:0,changed:1,added:2};
 items.sort((a,b)=>priority[a.action]-priority[b.action]||a.owner.localeCompare(b.owner)||a.name.localeCompare(b.name));
 const result={before:version(previous),current:version(db),cache:file,summary,count:items.length,scope:'Public extension API signatures and properties. Review candidates, not a compatibility guarantee.'};
 const limit=nint(o.limit??50,1,500);
 return {...result,items:items.slice(0,limit),truncated:items.length>limit,full_report:{...result,items}};
}
