import fs from 'node:fs';
import path from 'node:path';
import {invalid,read} from '../config.mjs';
import {checkCancelled} from '../requests.mjs';
import {exists,str,sha,nint,projectPath} from './util.mjs';

export async function discover({o,p}){
 const dir=path.resolve(o.dir??p.project_path),depth=nint(o.depth??5,0,30),limit=nint(o.limit??80,1,10000);
 const items=[],errors=[],queue=[[dir,0]];
 let visited=0;
 while(queue.length){
  const [folder,level]=queue.pop();
  if(++visited%50===0){await new Promise(resolve=>setImmediate(resolve));checkCancelled()}
  if(visited>80000)break;
  const file=path.join(folder,'project.godot');
  if(exists(file)&&!fs.lstatSync(file).isSymbolicLink()){
   const cfg=read(file);
   const version=cfg.match(/^config\/features=PackedStringArray\("([\d.]+)"/m)?.[1];
   const title=cfg.match(/^config\/name="(.+)"/m)?.[1]||path.basename(folder);
   const main=cfg.match(/^run\/main_scene="(.+)"/m)?.[1];
   if(!o.version||version?.startsWith(o.version))items.push({project:folder,title,main,version,sha256:sha(file)});
   if(!o.nested)continue;
  }
  if(level===depth)continue;
  try{
   const entries=fs.readdirSync(folder,{withFileTypes:true});
   for(const e of entries)if(e.isDirectory()&&!e.isSymbolicLink()&&!e.name.startsWith('.')&&!['node_modules','vendor','target'].includes(e.name))queue.push([path.join(folder,e.name),level+1]);
  }catch(e){errors.push({folder,code:e.code})}
 }
 items.sort((a,b)=>a.project.localeCompare(b.project));
 return {count:items.length,items:items.slice(0,limit),errors:errors.slice(0,limit),visited,truncated:queue.length>0||items.length>limit,full_report:{items,errors,visited}};
}

export async function api({p,o}){
 const {db,file}=await (await import('./docs.mjs')).database({p,o});
 const byName=new Map([...db.classes,...db.builtin_classes].map(c=>[c.name,c]));
 const filter=(s)=>!o.query||s.toLowerCase().includes(str(o.query).toLowerCase());
 const limit=o.limit??80;
 if(!o.class){
  const names=[...byName.keys()].filter(filter);
  return {version:db.header.version_full_name,classes:names.slice(0,limit),count:names.length,cache:file,full_report:{header:db.header,classes:names}};
 }
 const lineage=[],matches=[];
 for(let cl=byName.get(o.class);cl&&!lineage.includes(cl.name);cl=o.inherit===false?null:byName.get(cl.inherits)){
  lineage.push(cl.name);
  for(const kind of ['methods','properties','signals','enums','constants'])for(const m of cl[kind]??[]){
   if(filter(m.name))matches.push({kind,owner:cl.name,...m});
  }
 }
 if(!lineage.length)invalid('Unknown class '+o.class);
 return {lineage,cache:file,version:db.header.version_full_name,count:matches.length,items:matches.slice(0,limit),full_report:{header:db.header,lineage,items:matches}};
}

function cycles(records){
 // Kosaraju with explicit stacks so deep project chains don't overflow V8.
 const order=[],seen=new Set(),groups=[];
 for(const v of records.keys())if(!seen.has(v)){
  const stack=[[v,false]];
  while(stack.length){
   const [a,done]=stack.pop();
   if(done){order.push(a);continue}
   if(seen.has(a))continue;
   seen.add(a);stack.push([a,true]);
   for(const b of records.get(a)?.dependencies??[])if(records.has(b)&&!seen.has(b))stack.push([b,false]);
  }
 }
 seen.clear();
 for(const v of order.reverse())if(!seen.has(v)){
  const stack=[v],group=[];
  while(stack.length){
   const a=stack.pop();
   if(seen.has(a))continue;
   seen.add(a);group.push(a);
   for(const b of records.get(a)?.users??[])if(!seen.has(b))stack.push(b);
  }
  if(group.length>1)groups.push(group.sort());
 }
 return groups;
}
export function analyze({p,o},g,sourceText,inspect){
 const query=String(o.query||'').toLowerCase(),limit=o.limit??60;
 const reachable=new Set(),stack=['res://project.godot',...(o.roots??[])];
 for(const key of g.records.keys())if(key.endsWith('/plugin.cfg'))stack.push(key);
 while(stack.length){
  const u=stack.pop();
  if(reachable.has(u)||!g.records.has(u))continue;
  reachable.add(u);
  for(const dep of g.records.get(u).dependencies)stack.push(dep);
 }
 const data={cycles:cycles(g.records),unused_candidates:[],signals:[],nodes:[],exports:[],metrics:[],dependencies_missing:g.issues};
 const matches=(...x)=>!query||x.some(v=>String(v).toLowerCase().includes(query));
 for(const [key,item] of g.records){
  if(o.prefix&&!key.startsWith(o.prefix))continue;
  if(!reachable.has(key)&&!/\.(?:uid|import|md|json|gdignore|cfg|txt|csv|ini)$/i.test(key)&&!key.startsWith('res://addons/')&&matches(key))data.unused_candidates.push({path:key,bytes:item.size});
  if(!/\.(tscn|tres|cs|gd)$/.test(key))continue;
  const s=sourceText(projectPath(p,key));
  if(key.endsWith('.tscn')){
   const info=inspect(s,{limit:1000000});
   for(const n of info.nodes)if(matches(n.name,n.type,n.path))data.nodes.push({scene:key,...n});
   for(const sig of info.signals)if(matches(sig.signal,sig.method,sig.from,sig.to))data.signals.push({scene:key,...sig});
  }else if(/\.(gd|cs)$/.test(key)){
   const lines=s.split(/\r?\n/);
   let code=0,functions=0,decisions=0;
   for(const [i,line]of lines.entries()){
    const t=line.trim();
    if(!t||/^(#|\/\/)/.test(t))continue;
    code++;
    if(/^(?:static\s+)?func\s+/.test(t))functions++;
    if(/^(?:if|while|match|elif|for)\s+/.test(t))decisions++;
    if(/^(?:@export(?:_\w+)?(?:\(|\s|$)|\[Export)/.test(t)&&matches(key,t))data.exports.push({path:key,line:i+1,text:t.slice(0,240)});
    const sig=t.match(/\b(?:signal\s+([\w_]+)|([\w_.]+)\.(emit|connect|disconnect)\s*\(|(emit_signal|connect|disconnect)\s*\(\s*["']([^"']+))/);
    if(sig&&matches(key,t))data.signals.push({path:key,line:i+1,signal:sig[1]||sig[2]||sig[5],action:sig[3]||sig[4]||'declare',text:t.slice(0,240)});
   }
   if(matches(key))data.metrics.push({path:key,lines:lines.length,code,functions,branch_sites:decisions});
  }
 }
 data.metrics.sort((a,b)=>b.code-a.code);
 data.unused_candidates.sort((a,b)=>b.bytes-a.bytes);
 const summary={reachable:reachable.size,...Object.fromEntries(Object.entries(data).map(([k,a])=>[k,a.length]))};
 if(g.summary.native)summary.native=g.summary.native;
 return {summary,notice:'Static and optionally imported references. Dynamic paths, callbacks, generated files and project-specific loaders require review.',...Object.fromEntries(Object.entries(data).map(([k,a])=>[k,a.slice(0,limit)])),full_report:{summary,...data}};
}
