// A small, typed read-only query surface over one engine tree or one set of
// TSCN declarations. Nothing sent here is interpreted as script or a property
// getter. A source label is a path match, never a claim of runtime ownership.
import {setImmediate as yieldToIO} from 'node:timers/promises';
import {createHash} from 'node:crypto';
import {checkCancelled} from '../requests.mjs';
import {invalid,fault} from '../config.mjs';
import {nint,projectPath,sha} from './util.mjs';
import {expand} from './scene-graph.mjs';

const numeric=['depth','children','index','line','declarations'];
const names=['path','name','class','parent','script','source','instance','asset','asset_root','engine_path','declared_script','mesh_resource','shape_resource',...numeric,'declared'];
const ops=['eq','ne','in','contains','starts_with','ends_with','under','lt','lte','gt','gte'];
const limits={nodes:75000,depth:48,content:48*1024**2,page:1500000,filters:16,columns:names.length};
const has=(o,k)=>Object.hasOwn(o,k);
const bytes=v=>Buffer.byteLength(JSON.stringify(v));
function checkObject(o,fields,label){
 if(!o||typeof o!=='object'||Array.isArray(o))invalid('Expected an object for '+label);
 for(const k of Object.keys(o))if(!fields.includes(k))invalid('Unknown '+label+' field '+k);
}
function array(a,min,max,label){
 if(!Array.isArray(a)||a.length<min||a.length>max)invalid('Expected '+min+'..'+max+' items for '+label);
 return a;
}
function selected(fields,min,max){
 const a=array(fields,min,max,'selected columns');
 if(a.some(k=>!names.includes(k))||new Set(a).size!==a.length)invalid('Expected unique node columns: '+names.join(', '));
 return a;
}
function issue(reason){throw fault('SCENE_LIMIT','Node query exceeds '+reason,{limits})}
function conflict(reason){throw fault('CONFLICT',reason)}
function engineError(reason){throw fault('ENGINE_ERROR','Invalid scene tree: '+reason)}
function matchRule(r){
 checkObject(r,['field','op','value'],'filter');
 const {field,op,value}=r;
 if(!names.includes(field)||!ops.includes(op)||!has(r,'value'))invalid('Invalid node condition. Expected field, op and value');
 const num=numeric.includes(field),flag=field==='declared';
 const type=num?'number':flag?'boolean':'string';
 const valid=x=>x===null||(typeof x===type&&(num?Number.isSafeInteger(x):flag||x.length<=1024));
 if(op==='in'){
  if(!array(value,1,32,'filter values').every(valid))invalid('Wrong in-list type for '+field);
  const allowed=new Set(value);return x=>allowed.has(x[field]);
 }
 if(!valid(value))invalid('Wrong value type for '+field);
 if(op==='eq')return x=>x[field]===value;
 if(op==='ne')return x=>x[field]!==value;
 if(value===null||flag)invalid('Use eq, ne or in with a null value or boolean column');
 if(num){
  if(op==='lt')return x=>x[field]!==null&&x[field]<value;
  if(op==='lte')return x=>x[field]!==null&&x[field]<=value;
  if(op==='gt')return x=>x[field]!==null&&x[field]>value;
  if(op==='gte')return x=>x[field]!==null&&x[field]>=value;
  invalid('Expected a numeric comparison for '+field);
 }
 if(!value)invalid('Nonempty text required for '+op);
 const v=value.toLowerCase();
 if(op==='contains')return x=>x[field]!==null&&x[field].toLowerCase().includes(v);
 if(op==='starts_with')return x=>x[field]!==null&&x[field].toLowerCase().startsWith(v);
 if(op==='ends_with')return x=>x[field]!==null&&x[field].toLowerCase().endsWith(v);
 if(op==='under'){
  if(!['path','parent','asset_root','engine_path'].includes(field)||!value.startsWith('/')||value.includes('//')||value.length>1&&value.endsWith('/'))invalid('under expects an absolute node path');
  return x=>x[field]!==null&&(x[field]===value||x[field].startsWith(value==='/'?value:value+'/'));
 }
 invalid('Expected a text comparison for '+field);
}
function compile(s){
 checkObject(s,['fields','group_by','where','any','order_by','format'],'select');
 if(has(s,'fields')&&has(s,'group_by'))invalid('Use fields or group_by separately');
 const grouped=has(s,'group_by'),groups=grouped?selected(s.group_by,0,4):null;
 const columns=grouped?[...groups,'count']:has(s,'fields')?selected(s.fields,1,names.length):['path','class','script','asset'];
 const all=has(s,'where')?array(s.where,1,limits.filters,'where').map(matchRule):[];
 const any=has(s,'any')?array(s.any,1,limits.filters,'any').map(matchRule):[];
 if(all.length+any.length>limits.filters)invalid('At most 16 conditions');
 const predicate=x=>all.every(f=>f(x))&&(!any.length||any.some(f=>f(x)));
 const order=has(s,'order_by')?array(s.order_by,1,4,'order_by'):[];
 if(order.some(o=>{checkObject(o,['field','desc'],'order');return !(grouped?columns:names).includes(o.field)||has(o,'desc')&&typeof o.desc!=='boolean'})||
    new Set(order.map(o=>o.field)).size!==order.length)invalid('Use unique sort fields. Grouped rows support group columns and count');
 if(has(s,'format')&&!['object','array'].includes(s.format))invalid('Expected format object or array');
 return {predicate,groups,columns,order,format:s.format??'object'};
}
function options(o,role){
 const extras=role==='project'?['path','expand_instances']:role==='runtime'?['root','source_scene','max_depth']:['source_scene','max_depth'];
 checkObject(o,['select','offset','limit','expected_snapshot',...extras],'node query');
 const declared=role==='project';
 if(declared&&has(o,'expand_instances')&&o.expand_instances!==true)invalid('Node queries always expand nested text scenes');
 if(has(o,'expected_snapshot')&&(typeof o.expected_snapshot!=='string'||!/^[a-f0-9]{64}$/.test(o.expected_snapshot)))invalid('Expected a lowercase SHA-256 for expected_snapshot');
 const source=declared?o.path:o.source_scene;
 if((declared||has(o,'source_scene'))&&(typeof source!=='string'||!source.endsWith('.tscn')))invalid('Expected a project-local .tscn');
 if(has(o,'root')&&(typeof o.root!=='string'||!/^\/root(?:\/[^\/:\\\x00-\x1f]+)*$/.test(o.root)||o.root.split('/').some(x=>x==='.'||x==='..')||o.root.length>4096))invalid('Expected an absolute node path starting with /root');
 if(source&&has(o,'root'))invalid('The source_scene determines the runtime root');
 return {...compile(o.select),source,declared,max:has(o,'max_depth')?nint(o.max_depth,0,limits.depth):limits.depth,
  offset:has(o,'offset')?nint(o.offset,0,limits.nodes):0,limit:has(o,'limit')?nint(o.limit,1,10000):100};
}
const parentOf=p=>p.slice(0,p.lastIndexOf('/'))||null;
function lookup(nodes){
 const byPath=new Map(),children=new Map(),roots=new Map();
 for(const n of nodes){
  byPath.set(n.path,n);
  const up=parentOf(n.path);
  if(up)children.set(up,(children.get(up)??0)+1);
  if(n.instance&&/\.(?:glb|gltf)$/i.test(n.instance))roots.set(n.path,n.instance);
 }
 return {byPath,children,roots};
}
function ancestor(path,roots){
 if(!roots.size)return null;
 // Walk nearest matched importer roots, never an arbitrary string prefix.
 for(let p=path;p;p=parentOf(p))if(roots.has(p))return p;
 return null;
}
function liveRows(tree,max){
 const rows=[],seen=new Set();
 let truncated=false;
 function visit(n,depth,parent){
  if(typeof n?.path!=='string'||typeof n.name!=='string'||!n.name||n.name.includes('/')||typeof n.class!=='string'||!n.class||
     !Array.isArray(n.children)||n.script!=null&&typeof n.script!=='string')engineError('missing node fields');
  if(n.path.length>16384||n.name.length>4096||n.class.length>2048||(n.script?.length??0)>16384)issue('node lengths');
  if(parent!==null&&n.path!==parent+'/'+n.name)engineError('path and parent disagree');
  if(!n.path.endsWith('/'+n.name)||seen.has(n.path))engineError('ambiguous path');
  if(rows.length>=limits.nodes)issue('node count');
  seen.add(n.path);rows.push({node:n,depth});
  if(depth===max){if(n.children.length)truncated=true;return}
  for(const child of n.children)visit(child,depth+1,n.path);
 }
 visit(tree,0,null);return {rows,truncated};
}
function sortBy(order){
 return (a,b)=>{
  for(const {field,desc}of order){
   const x=a[field],y=b[field];if(x===y)continue;
   if(x===null||y===null)return x===null?1:-1;
   return (x<y?-1:1)*(desc?-1:1);
  }
  return 0;
 };
}

export async function queryNodes({p,o,call},role){
 const cfg=options(o,role);
 checkCancelled();
 const snapshot=createHash('sha256');
 const feed=v=>snapshot.update(JSON.stringify(v)).update('\n');
 feed([role,cfg.declared?null:cfg.max]);
 const source=cfg.source?(await expand(p,{path:cfg.source,expand_instances:true,limit:1},true)).full_report:null;
 const sourceRows=source?.nodes??[],{byPath,children,roots}=lookup(sourceRows);
 if(source)feed(source.sources.map(x=>[x.path,x.sha256]));
 let available=sourceRows,truncated=false,base=source?.root??null,engineRoot=null;
 if(!cfg.declared){
  const method=role==='editor'?'scene.tree':'runtime.tree';
  const args={max_depth:cfg.max+1,include_transforms:false};
  if(role==='runtime')args.root=source?'/root'+source.root:o.root??'/root';
  checkCancelled();
  const {tree}=await call(method,args);
  const result=liveRows(tree,cfg.max);
  engineRoot=tree.path;
  if(role==='runtime'&&engineRoot!==args.root)conflict('The runtime returned a different tree root');
  if(source&&'/'+tree.name!==source.root)conflict('The open scene root name differs from source_scene');
  available=result.rows;truncated=result.truncated;base='/'+tree.name;
 }
 const kept=[],sets=new Map(),assets=new Set();
 const sourcePaths=source?new Set(byPath.keys()):null;
 let exact=0,disagree=0,linked=0,matched=0,readBytes=0,groupBytes=0;
 const examples=[];
 const scope=cfg.declared?'Declared nodes only. Non-text instances stay opaque. Class, script and resource bindings reflect direct assignments only.':
  source?'One engine tree. The declared source is linked by root name and exact relative paths. asset marks the nearest GLB/glTF ancestor. Resource bindings are declarations. Ownership and live resource identity are unverified.':
  'One engine tree without a source file. Paths start at the selected root. Source, asset and declaration fields are null.';
 for(let index=0;index<available.length;index++){
  if(index%256===255){await yieldToIO();checkCancelled()}
  const x=available[index],n=cfg.declared?x:x.node;
  const path=cfg.declared?n.path:base+n.path.slice(engineRoot.length);
  const at=byPath.get(path),first=at?.declarations[0],parent=parentOf(path);
  const depth=cfg.declared?path.split('/').length-2:x.depth;
  if(depth>256)issue('declared path depth (256)');
  const assetRoot=ancestor(path,roots);
  // Outer declarations override inherited slots even when the explicit
  // override comes after the nested child in the serialized file.
  const ordered=at?.declarations?.toSorted((a,b)=>a.binding_depth-b.binding_depth)??[];
  const binding=key=>ordered.find(d=>has(d.bindings,key))?.bindings[key]??null;
  const declaredScript=binding('script');
  const row={path,name:n.name,class:cfg.declared?n.type:n.class,parent,depth,index,
   children:cfg.declared?(children.get(path)??0):n.children.length,
   script:cfg.declared?declaredScript:n.script??null,engine_path:cfg.declared?null:n.path,
   declared_script:declaredScript,mesh_resource:binding('mesh'),shape_resource:binding('shape'),
   declared:source?!!at:null,source:first?.source??null,line:first?.line??null,
   declarations:source?at?.declarations.length??0:null,instance:at?.instance??null,
   asset:assetRoot?roots.get(assetRoot):null,asset_root:assetRoot};
  if(at){
   exact++;sourcePaths.delete(path);
   if(at.type&&at.type!==row.class){disagree++;if(examples.length<8)examples.push({path,declared:at.type,observed:row.class})}
  }
  if(row.asset){assets.add(row.asset);linked++}
  const body=JSON.stringify(row);
  readBytes+=Buffer.byteLength(body);if(readBytes>limits.content)issue('input bytes');
  snapshot.update(body).update('\n');
  if(!cfg.predicate(row))continue;
  matched++;
  if(cfg.groups){
   const key=JSON.stringify(cfg.groups.map(k=>row[k]));
   if(!sets.has(key)){
    groupBytes+=Buffer.byteLength(key);
    if(groupBytes>limits.content)issue('group bytes');
    sets.set(key,{...Object.fromEntries(cfg.groups.map(k=>[k,row[k]])),count:0});
   }
   sets.get(key).count++;
  }else kept.push(row);
 }
 if(cfg.groups?.length===0&&sets.size===0)sets.set('[]',{count:0});
 const digest=snapshot.digest('hex');
 if(has(o,'expected_snapshot')&&o.expected_snapshot!==digest)conflict('Scene structure or source changed. Restart from offset 0');
 const all=cfg.groups?Array.from(sets.values()):kept;
 if(cfg.order.length)all.sort(sortBy(cfg.order));
 const columns=cfg.columns,out=[],full=[];
 let outputBytes=0,wire=0,capped=false;
 for(let i=0;i<all.length;i++){
  if(i%512===511){await yieldToIO();checkCancelled()}
  const r=all[i];
  if(!p.report_path&&(i<cfg.offset||i>=cfg.offset+cfg.limit||capped))continue;
  const item=cfg.format==='array'?columns.map(k=>r[k]):Object.fromEntries(columns.map(k=>[k,r[k]]));
  const cost=bytes(item)+1;
  if(p.report_path){
   outputBytes+=cost;if(outputBytes>limits.content)issue('report bytes');
   full.push(item);
  }
  if(i<cfg.offset||i>=cfg.offset+cfg.limit||capped)continue;
  if(cost+wire>limits.page){if(!out.length)issue('single result');capped=true;continue}
  out.push(item);wire+=cost;
 }
 checkCancelled();
 if(source){
  for(const file of source.sources){
   checkCancelled();
   if(sha(projectPath(p,file.path))!==file.sha256)conflict('A scene file changed during the node query');
  }
 }
 const next=cfg.offset+out.length;
 const summary={role,root:base,engine_root:engineRoot,scene:source?.path??null,
  snapshot:digest,examined:available.length,matched,total:all.length,columns,format:cfg.format,
  grouped:!!cfg.groups,max_depth:cfg.declared?null:cfg.max,tree_truncated:truncated,
  source:source?{files:source.sources.length,nodes:sourceRows.length,complete:source.complete,issues:source.counts.issues,
   opaque:source.counts.opaque,matched_paths:exact,missing:sourcePaths.size,unmatched:available.length-exact,
   class_mismatches:disagree,examples,asset_paths:assets.size,asset_rows:linked}:null,scope};
 return {...summary,offset:cfg.offset,rows:out,returned:out.length,truncated:next<all.length,next_offset:next<all.length?next:null,
  ...(p.report_path?{full_report:{...summary,sources:source?.sources??[],rows:full,returned:full.length,offset:0,truncated:false,next_offset:null}}:{})};
}
