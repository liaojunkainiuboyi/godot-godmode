import fs from 'node:fs';
import path from 'node:path';
import {invalid,fault,read,projectFile} from '../config.mjs';
import {str,sha,hash,exists,list,privateFile,projectPath,resource,name,nint,slash,vec} from './util.mjs';
import {commit,recover,history} from './journal.mjs';
import {inspectGLB} from './glb.mjs';
import {checkCancelled} from '../requests.mjs';

const textExt=new Set('.gd .cs .tscn .tres .gdshader .gdshaderinc .cfg .ini .json .gdextension .godot .import .uid .gdshaderinclude .tres .shader .gltf'.split(' '));
const paths=s=>[...s.matchAll(/(?:res:\/\/|uid:\/\/)[^"'\x00\r\n;]*?(?=["'\r\n;]|$)/gm)].map(x=>x[0].trim());
const attr=(line,k)=>line.match(new RegExp('(?:^| )'+k+'="((?:[^"\\\\]|\\\\.)*)"'))?.[1];
const uidRE=/\buid:\/\/[a-z0-9]+\b/g;
const defsRE=/^\s*(?:(?:@\w+(?:\(.*?\))?|static)\s+)*(?:class_name|func|class|signal|const|var|enum)\s+([\p{L}\p{N}_]+)/u;
function sourceText(file){
 if(!textExt.has(path.extname(file).toLowerCase())||fs.statSync(file).size>64*1024*1024)return '';
 return read(file).replace(/^\uFEFF/,'');
}
function declared(rel,s){
 if(rel.endsWith('.uid'))return s.trim().match(/^uid:\/\/[a-z0-9]+$/)?.[0];
 if(rel.endsWith('.import'))return s.match(/^uid="(uid:\/\/[a-z0-9]+)"/m)?.[1];
 if(/\.(?:tscn|tres)$/.test(rel))return attr(s.split('\n',1)[0],'uid');
}
function inspectText(s,o){
 const nodes=[],resources=[],signals=[],symbols=[];
 const includes=q=>!o.query||q.toLowerCase().includes(o.query.toLowerCase());
 let node;
 for(const [i,line] of s.split(/\r?\n/).entries()){
  if(line.startsWith('[')){
   node=null;
   const k=line.split(/[ \]]/,1)[0];
   if(k==='[node'){
    const parent=attr(line,'parent'),label=attr(line,'name');
    node={name:label,type:attr(line,'type'),path:parent?(parent==='.'?'':parent+'/')+label:'.',line:i+1,instance:line.match(/instance=ExtResource\("([^"]+)"\)/)?.[1],refs:[]};
    nodes.push(node);
   }else if(k==='[ext_resource'||k==='[sub_resource')resources.push({type:attr(line,'type'),path:attr(line,'path'),uid:attr(line,'uid'),id:attr(line,'id'),line:i+1});
   else if(k==='[connection')signals.push({signal:attr(line,'signal'),from:attr(line,'from'),to:attr(line,'to'),method:attr(line,'method'),line:i+1});
  }else if(node&&line.includes('Resource(')){
   for(const m of line.matchAll(/(Ext|Sub)Resource\("([^"]+)"\)/g))node.refs.push({key:line.split('=',1)[0].trim(),id:m[2],kind:m[1]});
  }
  const sym=line.length<8192?line.match(defsRE):null;
  if(sym)symbols.push({name:sym[1],line:i+1,declaration:line.trim().slice(0,190)});
 }
 const indices=new Map(resources.map(x=>[x.id,x]));
 for(const n of nodes)for(const ref of n.refs)if(ref.kind==='Ext')ref.path=indices.get(ref.id)?.path;
 const limit=o.limit??80;
 return {counts:{nodes:nodes.length,resources:resources.length,signals:signals.length,symbols:symbols.length},
  ...Object.fromEntries(Object.entries({nodes,resources,signals,symbols}).map(([k,arr])=>[k,arr.filter(x=>includes(JSON.stringify(x))).slice(0,limit)]))};
}
export async function graph(p,o={}){
 const files=list(p.project_path,{project:true});
 const records=new Map(),byUID=new Map(),issues=[],refs=[],summary={files:0,nodes:0,connections:0,symbols:0,bytes:0,extensions:{}};
 const definitions=new Map(),uses=new Map();
 for(const [i,file] of files.entries()){
  if(i%40===0){await new Promise(resolve=>setImmediate(resolve));checkCancelled()}
  const rel=resource(p,file),ext=path.extname(file).toLowerCase();
  if(/\/export_credentials\.cfg$/i.test(rel)||rel.includes('/.'))continue;
  const s=sourceText(file),size=fs.statSync(file).size;
  summary.files++;summary.bytes+=size;summary.extensions[ext]=(summary.extensions[ext]||0)+1;
  const uid=declared(rel,s),source=rel.replace(/\.(?:import|uid)$/,'');
  if(uid){
   if(!byUID.has(uid))byUID.set(uid,new Set());
   byUID.get(uid).add(source);
  }
  const record={path:rel,size,sha256:sha(file),uid,dependencies:[],users:[]};
  records.set(rel,record);
  if(!s)continue;
  if(ext==='.tscn'){record.nodes=s.match(/^\[node /gm)?.length??0;record.connections=s.match(/^\[connection /gm)?.length??0;
   summary.nodes+=record.nodes;summary.connections+=record.connections}
  if(ext==='.gd'||ext==='.cs'){
   record.symbols=[];
   for(const [idx,line] of s.split(/\r?\n/).entries()){
    const sym=line.match(defsRE);
    if(sym)record.symbols.push({name:sym[1],line:idx+1});
    const cls=line.match(/^\s*class_name\s+(\w+)/)?.[1];
    if(cls)definitions.set(cls,rel);
   }
   uses.set(rel,new Set(s.match(/\b[A-Z]\w*\b/g)??[]));
   summary.symbols+=record.symbols.length;
  }
  const targets=new Set();
  if(['.tscn','.tres'].includes(ext)){
   for(const m of s.matchAll(/^\[ext_resource [^\r\n]+/gm)){
    const t=attr(m[0],'path'),id=attr(m[0],'uid');
    if(t&&id)refs.push({from:rel,to:t,uid:id});
   }
  }
  for(const t of paths(s)){
   if(t===uid||t===source||t.startsWith('res://.godot/')||t.includes('%')||t.includes('{')||t.includes('::')||t.length>900||t.endsWith('/'))continue;
   if(t.startsWith('uid://')||path.extname(t))targets.add(t);
  }
  for(const m of s.matchAll(/(?:\b(?:preload|load)\s*\(\s*|#include\s+|^\[ext_resource .*?path=)["']([^"']+)["']/gm)){
   if(!m[1].includes('://'))targets.add('res://'+path.posix.normalize(path.posix.join(path.posix.dirname(rel.slice(6)),m[1])));
  }
  record.raw=[...targets];
 }
 if(o.engine_dependencies===true)summary.native=await (await import('./imported.mjs')).imported(p,o,records,byUID,issues);
 for(const [uid,set]of byUID)if(set.size>1)issues.push({kind:'duplicate_uid',uid,paths:[...set]});
 for(const ref of refs)if(byUID.has(ref.uid)&&!byUID.get(ref.uid).has(ref.to))issues.push({kind:'uid_path_disagreement',...ref,actual:[...byUID.get(ref.uid)]});
 for(const [rel,record] of records){
  const targets=new Set();
  for(const id of record.raw??[]){
   if(id.startsWith('uid://')){
    const resolved=byUID.get(id);
    if(resolved)for(const t of resolved)targets.add(t);
    else if(/^uid:\/\/[a-z0-9]+$/.test(id))issues.push({kind:'unresolved_uid',path:rel,uid:id});
   }else targets.add(id);
  }
  delete record.raw;
  if(uses.has(rel))for(const cls of uses.get(rel))if(definitions.has(cls))targets.add(definitions.get(cls));
  if(rel.endsWith('.uid')||rel.endsWith('.import')){
   const src=rel.replace(/\.(?:uid|import)$/,'');
   if(!records.has(src))issues.push({kind:'orphan_sidecar',path:rel});
   else records.get(src).uid??=record.uid;
  }
  targets.delete(rel);
  for(const t of targets){
   if(!records.has(t)){
    issues.push({kind:/\.(?:tscn|tres|godot|import|gdshader|gdshaderinc)$/.test(rel)?'missing_resource':'unresolved_literal',path:rel,target:t});
    continue;
   }
   record.dependencies.push(t);records.get(t).users.push(rel);
  }
 }
 summary.uids=byUID.size;summary.edges=[...records.values()].reduce((n,r)=>n+r.dependencies.length,0);summary.issues=issues.length;
 return {summary,issues,records,byUID};
}
function closure(graph,start,key,depth){
 const visited=new Set([start]),queue=[[start,0]],result=[];
 for(let i=0;i<queue.length;i++){
  const [id,d]=queue[i];if(d>=depth)continue;
  for(const next of graph.records.get(id)?.[key]||[])if(!visited.has(next)){visited.add(next);queue.push([next,d+1]);result.push({path:next,depth:d+1})}
 }
 return result;
}
function encode(v){
 if(v===null||typeof v==='string'||typeof v==='boolean'||Number.isFinite(v))return JSON.stringify(v);
 if(v?.type&&['Vector2','Vector3','Vector4','Color','Transform3D','Basis','Quaternion'].includes(v.type)){
  const n={Vector2:2,Vector3:3,Vector4:4,Color:4,Transform3D:12,Basis:9,Quaternion:4}[v.type];
  return v.type+'('+vec(v.args,n).join(', ')+')';
 }
 invalid('Unsupported scalar or Godot variant');
}
export function modifyText(s,e){
 if(e.op==='replace'){
  const old=str(e.find,'find');
  if(typeof e.replace!=='string')invalid('Missing replacement');
  const parts=s.split(old),count=e.count??1;
  if(!Number.isSafeInteger(count)||count<1||parts.length-1!==count)throw fault('MATCH_COUNT','Text replacement must match the exact count',{count:parts.length-1});
  return parts.join(e.replace);
 }
 if(!['set_node','set_resource','set_setting'].includes(e.op))invalid('Unknown text edit '+e.op);
 if(!/^[\p{L}\p{N}_./:-]+$/u.test(str(e.key)))invalid('Invalid property');
 const nl=s.includes('\r\n')?'\r\n':'\n',lines=s.split(/\r?\n/);
 const matches=[];
 for(const [i,line] of lines.entries()){
  if(!line.startsWith('['))continue;
  if(e.op==='set_setting'&&line==='['+str(e.section)+']')matches.push(i);
  if(e.op==='set_resource'&&(e.id?line.startsWith('[sub_resource ')&&attr(line,'id')===e.id:line==='[resource]'))matches.push(i);
  if(e.op==='set_node'&&line.startsWith('[node ')){
   const parent=attr(line,'parent'),n=parent?(parent==='.'?'':parent+'/')+attr(line,'name'):'.';
   if(n===str(e.node,'relative node path'))matches.push(i);
  }
 }
 if(matches.length!==1)throw fault('MATCH_COUNT','Section match must be unique',{matches});
 const start=matches[0],found=[];
 for(let i=start+1;i<lines.length&&!lines[i].startsWith('[');i++)if(lines[i].split('=',1)[0].trim()===e.key)found.push(i);
 if(found.length>1)invalid('Duplicate property');
 const next=e.key+' = '+encode(e.value);
 if(found.length){
  const old=lines[found[0]].split('=').slice(1).join('=').trim();
  if(!/^(?:true|false|null|-?\d+(?:\.\d+)?(?:e[+-]?\d+)?|"(?:[^"\\]|\\.)*"|\w+\([^()]*\))$/i.test(old))invalid('Use exact replace for multiline or complex values');
  lines[found[0]]=next;
 }else lines.splice(start+1,0,next);
 return lines.join(nl);
}
const protectedPath=k=>/^res:\/\/(?:export_credentials\.cfg$|addons\/godot_pipeline(?:\/|$))/i.test(k);
export function planEdits(p,edits){
 if(!Array.isArray(edits)||!edits.length||edits.length>2048)invalid('Supply 1..2048 edits');
 const plans=new Map();
 for(const e of edits){
  const f=projectPath(p,e.path),key=resource(p,f);
  if(protectedPath(key))invalid('Protected project file');
  const plan=plans.get(key)??{path:key,expected:e.expected,data:exists(f)?fs.readFileSync(f):null};
  if(e.expected!==undefined&&plan.expected!==e.expected)invalid('Inconsistent preconditions');
  if(e.op==='delete')plan.data=null;
  else if(e.op==='move'){
   const to=projectPath(p,e.to),dest=resource(p,to);
   if(!plan.data||exists(to)||plans.has(dest)||protectedPath(dest))invalid('Move needs a source and new destination');
   plans.set(dest,{path:dest,expected:null,data:plan.data});plan.data=null;
  }else{
   if(!textExt.has(path.extname(f).toLowerCase()))invalid('Text edits require recognized text files');
   if(e.op==='write'){
    if(typeof e.text!=='string')invalid('Expected text');
    plan.data=Buffer.from(e.text);
   }else{
    if(!plan.data)invalid('Missing file '+key);
    plan.data=Buffer.from(modifyText(plan.data.toString('utf8'),e));
   }
  }
  plans.set(key,plan);
 }
 return [...plans.values()];
}

function addons(p,o,op){
 const parent=projectPath(p,'addons'),text=read(projectFile(p));
 const block=text.match(/^\[editor_plugins\]\s*\r?\n([\s\S]*?)(?=^\[|(?![\s\S]))/m)?.[1]??'';
 const enabled=Array.from(block.match(/^\s*enabled\s*=\s*PackedStringArray\((.*)\)/m)?.[1]?.matchAll(/"([^"]+)"/g)??[],m=>m[1]);
 const status=n=>{
  const dir=projectPath(p,'addons/'+name(n)),key=resource(p,dir)+'/plugin.cfg';
  const files=fs.existsSync(dir)?list(dir):[];
  return {name:n,installed:exists(path.join(dir,'plugin.cfg')),enabled:enabled.includes(key),files:files.length,
    digest:hash(JSON.stringify(files.map(f=>[slash(path.relative(dir,f)),sha(f)])))};
 };
 if(op==='addons')return {enabled,addons:fs.existsSync(parent)?fs.readdirSync(parent,{withFileTypes:true}).filter(d=>d.isDirectory()&&!d.name.startsWith('.')).map(d=>status(d.name)).filter(a=>a.installed):[]};
 const n=name(o.name),a=o.action,st=status(n),plan=[],obsolete=[];
 if(n.toLowerCase()==='godot_pipeline'||!['install','update','enable','disable','remove'].includes(a))invalid('Unsupported addon action');
 if(st.installed===(a==='install'))invalid('Check installed addon state');
 if(['update','remove'].includes(a)&&o.apply&&o.expected!==st.digest)throw fault('CONFLICT','Review the current addon digest first',st);
 const dir=projectPath(p,'addons/'+n),key=resource(p,dir)+'/plugin.cfg';
 if(['install','update'].includes(a)){
  const src=path.resolve(str(o.source));
  if(!exists(path.join(src,'plugin.cfg'))||fs.lstatSync(path.join(src,'plugin.cfg')).isSymbolicLink()||fs.lstatSync(src).isSymbolicLink())invalid('Select a local addon directory with plugin.cfg');
  const cfg=read(path.join(src,'plugin.cfg'));
  const script=cfg.match(/^\s*script\s*=\s*"([^"]+)"/m)?.[1];
  if(!/^\s*\[plugin\]/m.test(cfg)||!script||!exists(projectPath({project_path:src},script.replace('res://addons/'+n+'/',''))))invalid('Expected a [plugin] and an existing local script in the addon');
  for(const f of list(src,{skip:['.git','.godot','node_modules']})){
   if(f.endsWith('.import'))continue;
   const rel='addons/'+n+'/'+slash(path.relative(src,f)),dest=projectPath(p,rel);
   if(a==='install'&&exists(dest))invalid('Would overwrite existing content');
   plan.push({path:rel,expected:exists(dest)?sha(dest):null,data:fs.readFileSync(f)});
  }
  if(a==='update'){
   const next=new Set(plan.map(e=>resource(p,projectPath(p,e.path))));
   for(const f of list(dir)){
    const rel=resource(p,f);
    if(next.has(rel)||/\.(import|uid)$/.test(rel))continue;
    obsolete.push(rel);
    if(o.prune===true)plan.push({path:rel,expected:sha(f),data:null});
   }
  }
 }
 if(a==='remove')for(const f of list(dir))plan.push({path:resource(p,f),data:null,expected:sha(f)});
 if(['enable','disable','remove'].includes(a)){
  const next=enabled.filter(x=>x!==key);
  if(a==='enable')next.push(key);
  const line='enabled=PackedStringArray('+next.map(x=>JSON.stringify(x)).join(', ')+')';
  if(block&& !/^\s*enabled\s*=\s*PackedStringArray\(.*\)/m.test(block))invalid('Unsupported editor plugin list');
  const updated=block?text.replace(block,block.replace(/^([ \t]*)enabled\s*=\s*PackedStringArray\(.*\)/m,line)):text.trimEnd()+'\n\n[editor_plugins]\n'+line+'\n';
  plan.push({path:'project.godot',data:Buffer.from(updated),expected:hash(text)});
 }
 const result=commit(p,plan,{apply:o.apply,label:'addon '+a+' '+n});
 const after=status(n);
 if(result.applied)after.enabled=addons(p,{},'addons').enabled.includes(key);
 return {before:st,...result,obsolete,after};
}
export async function run(ctx){
 if(ctx.op==='extensions')return (await import('./extensions.mjs')).extensionList(ctx.p);
 if(ctx.op==='bridge')return (await import('./install.mjs')).bridge(ctx);
 if(ctx.op==='import'){
  const {ensureIdle}=await import('./util.mjs');ensureIdle(ctx.p);
  if('embedded_glb'in ctx.o&&typeof ctx.o.embedded_glb!=='boolean')invalid('Use boolean embedded_glb');
  if(ctx.o.embedded_glb){
   if(ctx.o.read_only)invalid('The GLB asset import requires a writable project copy');
   return (await import('./assets.mjs')).checkImport(ctx.call,ctx.p);
  }
  return ctx.call('script.import',{read_only:ctx.o.read_only??false});
 }
 if(ctx.op==='debug_alias')return (await import('./legacy-path.mjs')).alias(ctx.p,ctx.o);
 if(ctx.op==='engines'){
  const {engine}=await import('../config.mjs'),{candidates,digest}=await import('../engines.mjs');
  const folders=ctx.o.folders??[];
  if(!Array.isArray(folders)||folders.length>30||folders.some(d=>typeof d!=='string'||!path.isAbsolute(d)))invalid('Expected absolute engine folders');
  const engines=candidates(ctx.p.godot||process.env.GODOT_BIN||engine,{folders}).slice(0,ctx.o.limit??30);
  if(ctx.o.hashes)for(const item of engines)item.sha256=digest(item.path);
  return {engines};
 }
 const {op,p,o}=ctx;
 if(o.engine_dependencies!==undefined&&(typeof o.engine_dependencies!=='boolean'||!['index','impact','audit','analyze'].includes(op)))invalid('engine_dependencies requires a read-only graph query and a boolean');
 if(op==='migrate')return (await import('./migration.mjs')).migrate(ctx);
 if(op==='docs'||op==='api_diff'){
  const {docs,apiDiff}=await import('./docs.mjs');
  return op==='docs'?docs(ctx):apiDiff(ctx);
 }
 if(['discover','api'].includes(op))return (await import('./analysis.mjs'))[op](ctx);
 if(['recipe','recipes','engine_batch','mesh_library','visual_shader'].includes(op))return (await import('./engine-edits.mjs')).run(ctx);
 const limit=o.limit??60;
 if(op==='history')return {history:history(p,limit)};
 if(['recover','rollback'].includes(op))return recover(p,{id:o.id,apply:o.apply},op==='rollback');
 if(op==='batch')return commit(p,planEdits(p,o.edits),{label:o.label,apply:o.apply});
 if(op==='addons'||op==='addon')return addons(p,o,op);
 if(op==='inspect'){
  if('expand_instances'in o&&typeof o.expand_instances!=='boolean')invalid('Expected boolean expand_instances');
  if(o.expand_instances)return (await import('./scene-graph.mjs')).expand(p,o);
  if('offset'in o)invalid('Use offset with expand_instances');
  const f=projectPath(p,o.path);
  if(!exists(f)||privateFile(f))invalid('Missing or protected file');
  if(f.toLowerCase().endsWith('.glb'))return inspectGLB(f,false);
  return {path:resource(p,f),sha256:sha(f),...inspectText(sourceText(f),o)};
 }
 if(op==='search'){
  const query=str(o.query).toLowerCase(),results=[];
  let count=0;
  for(const f of list(p.project_path,{project:true})){
   const rel=resource(p,f);
   if(/export_credentials\.cfg$/i.test(rel)||(o.prefix&&!rel.startsWith(o.prefix)))continue;
   const s=sourceText(f);
   if(!s)continue;
   for(const [index,line]of s.split(/\r?\n/).entries()){
    const col=line.toLowerCase().indexOf(query);
    if(col===-1||o.definitions_only&&!line.match(defsRE))continue;
    count++;if(results.length<limit)results.push({path:rel,line:index+1,column:col+1,text:line.slice(Math.max(0,col-70),col+155)});
   }
  }
  return {results,count};
 }
 const g=await graph(p,o);
 if(op==='analyze')return (await import('./analysis.mjs')).analyze(ctx,g,sourceText,inspectText);
 if(op==='uid_batch'){
  if(!Array.isArray(o.changes)||!o.changes.length||o.changes.length>1024)invalid('Need 1..1024 UID changes');
  const map=new Map(),used=new Set();
  for(const change of o.changes){
   const {uid,new_uid}=change;
   if(g.byUID.get(uid)?.size!==1||map.has(uid)||used.has(new_uid)||!/^uid:\/\/[a-y0-8]{1,13}$/.test(new_uid)||uid===new_uid)invalid('Require distinct valid UIDs with unambiguous sources');
   used.add(new_uid);map.set(uid,new_uid);
  }
  for(const id of used)if(g.byUID.has(id)&&!map.has(id))invalid('Conflicting destination UID');
  const plan=[];
  for(const x of g.records.values()){
   const file=projectPath(p,x.path);
   if(!sourceText(file).includes('uid://'))continue;
   const s=read(file),next=s.replace(uidRE,id=>map.get(id)||id);
   if(s!==next)plan.push({path:x.path,expected:x.sha256,data:Buffer.from(next)});
  }
  return {changes:o.changes,...commit(p,plan,{apply:o.apply,label:'UID batch'})};
 }
 if(op==='index'||op==='audit'){
  const files=[...g.records.values()].filter(x=>!o.prefix||x.path.startsWith(o.prefix));
  const full_report={...g.summary,issues:g.issues,files};
  return {summary:g.summary,issues:g.issues.slice(0,limit),files:o.include_files?files.slice(0,limit):undefined,full_report};
 }
 if(op==='impact'){
  const file=resource(p,projectPath(p,o.path)),root=g.records.get(file);
  if(!root)invalid('No indexed resource '+file);
  const d=nint(o.depth??15,1,200);
  const deps=closure(g,file,'dependencies',d),users=closure(g,file,'users',d);
  return {path:file,sha256:root.sha256,dependencies:deps.slice(0,limit),users:users.slice(0,limit),outgoing:deps.length,incoming:users.length,full_report:{root,dependencies:deps,users}};
 }
 if(op==='uid'){
  const source=o.uid?null:resource(p,projectPath(p,o.path));
  const uid=o.uid??(g.records.get(source)?.uid||g.records.get(source+'.uid')?.uid||g.records.get(source+'.import')?.uid);
  if(!uid||!g.byUID.has(uid))invalid('No known UID for this path');
  const result={uid,paths:[...g.byUID.get(uid)]};
  if(!o.new_uid)return result;
  if(!/^uid:\/\/[a-y0-8]{1,13}$/.test(o.new_uid)||g.byUID.has(o.new_uid)||result.paths.length!==1)invalid('Require a unique Godot UID and an unambiguous source');
  const plan=[];
  for(const x of g.records.values()){
   const file=projectPath(p,x.path);
   if(!sourceText(file).includes(uid))continue;
   const s=read(file);
   const next=s.replace(uidRE,id=>id===uid?o.new_uid:id);
   if(next!==s)plan.push({path:x.path,expected:x.sha256,data:Buffer.from(next)});
  }
  return {...result,new_uid:o.new_uid,...commit(p,plan,{apply:o.apply,label:'uid '+uid})};
 }
 invalid('Unknown project operation');
}
