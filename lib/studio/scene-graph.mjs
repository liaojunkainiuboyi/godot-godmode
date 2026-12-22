// Project-local, static traversal. No engine launch, import, eval or side effects.
// Parse declarations once per distinct file. Expand every occurrence
// of an instance, but detect cycles on its own branch, not with a global visited flag.
import fs from 'node:fs';
import {setImmediate as yieldToIO} from 'node:timers/promises';
import {fault,invalid} from '../config.mjs';
import {hash,sha,nint,privateFile,projectPath,resource,separateReport} from './util.mjs';
import {checkCancelled} from '../requests.mjs';

const bounds={files:256,depth:32,paths:75000,visits:160000,source_bytes:128*1024**2,path_bytes:24*1024**2};
function decode(t){
 if(typeof t!=='string'||!t.includes('\\'))return t;
 try{return JSON.parse('"'+t+'"')}catch{invalid('Unsupported escaped scene label')}
}
function checkName(v){
 if(!v||typeof v!=='string'||v.length>4096||v==='.'||v==='..'||/[\x00-\x1f\\/]/.test(v))invalid('Invalid declared node name');
 return v;
}
function resolve(p,uri){
 if(typeof uri!=='string'||uri.length>4096||!/\.tscn$/i.test(uri)||/(?:credential|password|secret|private_key|\.env)/i.test(uri))
  invalid('Expected project-local .tscn');
 const f=projectPath(p,uri);
 if(privateFile(f))invalid('Protected source');
 separateReport(p.report_path,f);
 return f;
}
function tooBig(limit){throw fault('SCENE_LIMIT','Scene traversal exceeds '+limit,{bounds})}
function changed(path){throw fault('CONFLICT','Scene source changed during traversal',{path})}

// Keep declaration headers only, preserving origin line numbers. Ignore apparent
// nodes inside a quoted multiline property. This is deliberately not a Variant
// decoder. Unknown instance expressions are surfaced, never silently evaluated.
function declarations(src,links=false){
 let current=null;
 let quoted=false,header=false,line=0,start=0;
 const nodes=[],ext=new Map();
 const field=(row,k)=>row.match(new RegExp('(?:^|\\s)'+k+'\\s*=\\s*"((?:[^"\\\\]|\\\\.)*)"'))?.[1];
 while(start<src.length){
  let end=src.indexOf('\n',start);if(end<0)end=src.length;
  let row=src.slice(start,end).trim();
  line++;start=end+1;
  if(!row)continue;
  const inString=quoted;
  const tag=!quoted&&row.match(/^\[(gd_scene|ext_resource|node|sub_resource|connection|editable)(?=[\]\s])/);
  if(!quoted&&row[0]===';')continue;
  // Skip big packed arrays without per-byte JS work.
  if(quoted||row.includes('"')||row.includes(';')){
   for(let i=0;i<row.length;i++){
    if(quoted&&row[i]==='\\'){i++;continue}
    if(row[i]==='"')quoted=!quoted;
    else if(!quoted&&row[i]===';'){row=row.slice(0,i).trimEnd();break}
   }
  }
  if(!tag){
   if(!header)invalid('Expected Godot 4 text scene header');
   // Only whole assignment lines in a node section can attach a resource.
   // Strings, comments and Variant expressions must never be evaluated.
   if(links&&current&&!inString&&!quoted&&row.length<=16384){
    const m=row.match(/^(script|mesh|shape)\s*=\s*(?:null|(ExtResource|SubResource)\(\s*"((?:[^"\\]|\\.)+)"\s*\))\s*$/);
    if(m){
     const [,key,kind,id]=m;
     current[key]=kind?{kind,id}:null;
    }
   }
   continue;
  }
  current=null;
  if(quoted||!row.endsWith(']')||row.length>1048576)invalid('Incomplete or oversized scene declaration');
  if(tag[1]==='gd_scene'){
   if(header||!/\sformat\s*=\s*[34](?=[\s\]])/.test(row))invalid('Expansion requires a single Godot 4 text scene in format 3 or 4');
   header=true;continue;
  }
  if(!header)invalid('Missing text scene header');
  if(tag[1]==='ext_resource'){
   const id=field(row,'id');
   if(!id||ext.has(id))invalid('Missing or duplicate external resource ID');
   if(ext.size>=bounds.paths)tooBig('resources');
   ext.set(id,{type:field(row,'type'),path:decode(field(row,'path'))});
  }else if(tag[1]==='node'){
   if(nodes.length>=bounds.paths)tooBig('paths');
   const name=checkName(decode(field(row,'name'))),parent=decode(field(row,'parent'));
   if(nodes.length?!parent:parent!==undefined)invalid('Expected one root and parent paths on all descendants');
   const instance=row.match(/\sinstance\s*=\s*ExtResource\(\s*"((?:[^"\\]|\\.)+)"\s*\)/)?.[1];
   const unresolved=!instance&&/\sinstance(?:_placeholder)?\s*=/.test(row);
   nodes.push({line,name,type:decode(field(row,'type')),instance,unresolved,
    path:parent?(parent==='.'?'':parent+'/')+name:'.'});
   if(links){current={};nodes.at(-1).bindings=current}
  }
 }
 if(quoted||!nodes.length)invalid('Incomplete scene or missing root');
 return {ext,nodes};
}

export async function expand(p,o,links=false){
 if(Object.keys(o).some(k=>!['path','query','offset','limit','expand_instances'].includes(k)))invalid('Unknown option for scene traversal');
 const limit=nint(o.limit??200,1,10000),offset=nint(o.offset??0,0,bounds.paths);
 if('query'in o&&(typeof o.query!=='string'||o.query.length>256))invalid('Expected a text query of up to 256 characters');
 const query=(o.query??'').toLowerCase();
 const nodes=new Map(),files=new Map(),issues=[];
 let visits=0,source_bytes=0,path_bytes=0,instances=0,expanded=0,opaque=0,overrides=0,issue_count=0;
 const warn=(code,path,at,other={})=>{
  issue_count++;if(issues.length<100)issues.push({code,path,source:at.source,line:at.line,...other});
 };
 async function load(uri){
  checkCancelled();
  const entry=resolve(p,uri),stat=fs.lstatSync(entry,{throwIfNoEntry:false});
  if(!stat?.isFile())return null;
  const file=fs.realpathSync.native(entry);
  if(files.has(file))return files.get(file);
  if(files.size>=bounds.files)tooBig('files');
  if(stat.size>64*1024**2||source_bytes+stat.size>bounds.source_bytes)tooBig('source_bytes');
  const body=fs.readFileSync(file);source_bytes+=body.length;
  if(source_bytes>bounds.source_bytes)tooBig('source_bytes');
  let src;
  try{src=new TextDecoder('utf8',{fatal:true}).decode(body)}catch{invalid('Expected UTF-8 scene text')}
  const {ext,nodes}=declarations(src,links);
  const result={file,path:resource(p,entry),bytes:body.length,sha256:hash(body),nodes,ext};
  files.set(file,result);await yieldToIO();checkCancelled();
  return result;
 }
 function place(path,at){
  if(path.length>16384)tooBig('path length');
  if(++visits>bounds.visits)tooBig('visits');
  path_bytes+=Buffer.byteLength(path)+Buffer.byteLength(at.source)+Buffer.byteLength(at.instance||'');
  if(path_bytes>bounds.path_bytes)tooBig('path_bytes');
  const old=nodes.get(path);
  if(old){
   if(old.declarations.some(x=>x.source===at.source))invalid('Duplicate node path in text scene');
   if(old.type&&at.type&&old.type!==at.type)warn('type_conflict',path,at);
   if(!old.type)old.type=at.type;
   old.declarations.push(at);
   if(at.instance&&!old.instance)old.instance=at.instance;
   overrides++;
  }else{
   if(nodes.size>=bounds.paths)tooBig('paths');
   nodes.set(path,{path,name:path.slice(path.lastIndexOf('/')+1),type:at.type,instance:at.instance,declarations:[at]});
  }
 }
 async function visit(row,root,parents){
  if(parents.length>=bounds.depth)tooBig('depth');
  const trail=[...parents,row.file];
  for(const [i,n] of row.nodes.entries()){
   if(visits%256===255){await yieldToIO();checkCancelled()}
   const name=n.name,relative=n.path;
   if(i&&(!relative||relative.length>16384||relative.split('/').map(checkName).at(-1)!==name))invalid('Bad scene node path');
   const path=i?root+'/'+relative:root;
   const external=row.ext.get(n.instance);
   const instance=external?.path||null;
   const at={source:row.path,line:n.line,name,type:n.type??null,instance};
   if(links){
    at.binding_depth=parents.length;
    at.bindings={};
    for(const [key,v]of Object.entries(n.bindings)){
     const uri=!v?null:v.kind==='ExtResource'?row.ext.get(v.id)?.path??null:row.path+'::'+decode(v.id);
     if(uri&&uri.length>16384)tooBig('binding length');
     path_bytes+=Buffer.byteLength(uri??'');at.bindings[key]=uri;
    }
   }
   place(path,at);
   if(n.unresolved){instances++;warn('unsupported_instance',path,at);continue}
   if(!n.instance)continue;
   instances++;
   if(!instance){warn('unresolved_id',path,at);continue}
   if(!/\.tscn$/i.test(instance)){opaque++;continue}
   if(!instance.startsWith('res://')||external.type!=='PackedScene'){
    warn('unsupported_reference',path,at,{instance});continue;
   }
   const nested=await load(instance);
   if(!nested){warn('missing_scene',path,at,{instance});continue}
   if(trail.includes(nested.file)){warn('cycle',path,at,{instance});continue}
   expanded++;
   await visit(nested,path,trail);
  }
 }
 const main=await load(o.path);
 if(!main)invalid('Missing text scene');
 const root='/'+main.nodes[0].name;
 await visit(main,root,[]);
 const found=[];
 for(const n of nodes.values()){
  const parent=n.path.slice(0,n.path.lastIndexOf('/'));
  if(parent&&!nodes.has(parent))warn('parent_not_declared',n.path,n.declarations[0],{parent});
  if(!query||[n.path,n.type,...n.declarations.flatMap(v=>[v.source,v.instance,v.name])]
   .some(x=>x&&x.toLowerCase().includes(query)))found.push(n);
 }
 const sources=[];
 for(const row of files.values()){
  checkCancelled();
  const f=resolve(p,row.path);
  if(!fs.lstatSync(f,{throwIfNoEntry:false})?.isFile()||fs.realpathSync.native(f)!==row.file||sha(f)!==row.sha256)changed(row.path);
  sources.push({path:row.path,sha256:row.sha256,bytes:row.bytes,nodes:row.nodes.length});
 }
 const counts={files:files.size,nodes:nodes.size,instances,expanded,opaque,overrides,issues:issue_count,source_bytes};
 const summary={path:main.path,sha256:main.sha256,root,counts,complete:!opaque&&!issue_count,issues,issues_truncated:issue_count>issues.length,
  sources,matched:found.length,inputs_rechecked:true,scope:'Static Godot 4 text declarations only, not engine order, transforms or runtime state. Non-TSCN instances count as opaque. No scripts executed. Paths are relative to the scene root, beginning with its name.'};
 // Bound response bytes separately from traversal. A report can retain the full result.
 let wire=0;
 const page=[];
 for(const item of found.slice(offset,offset+limit)){
  const len=Buffer.byteLength(JSON.stringify(item));if(wire+len>1800000){if(!page.length)tooBig('single node');break}
  wire+=len;page.push(item);
 }
 const next=offset+page.length;
 return {...summary,nodes:page,offset,truncated:next<found.length,next_offset:next<found.length?next:null,
  full_report:{...summary,nodes:found}};
}
