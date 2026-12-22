// Read scene membership, named node paths and sibling order from decoded glTF
// metadata. Never edit source GLBs. The array of nodes may be freely reindexed.
import {fault,invalid} from '../config.mjs';
const check=(ok,reason)=>{if(!ok)throw fault('INVALID_GLB',reason)};
const valid=(n,count)=>Number.isSafeInteger(n)&&n>=0&&n<count;
const ptr=s=>s.replaceAll('~','~0').replaceAll('/','~1');
export function layoutMode(value){
 if(value!==undefined&&!['report','paths','ordered'].includes(value))invalid('Choose hierarchy report, paths or ordered');
 return value;
}
export function layout(g){
 const nodes=g.nodes===undefined?[]:g.nodes,scenes=g.scenes===undefined?[]:g.scenes;
 check(Array.isArray(nodes)&&nodes.length<=150000&&Array.isArray(scenes)&&scenes.length<=2048,'Invalid or too large GLB scene graph');
 check(g.scene===undefined||valid(g.scene,scenes.length),'Invalid default scene index');
 const readList=a=>{
  if(a===undefined)return [];
  check(Array.isArray(a)&&a.length<=nodes.length,'Invalid GLB node array');
  const seen=new Set();
  for(const k of a){
   check(valid(k,nodes.length)&&!seen.has(k),'Invalid or duplicate GLB node index');seen.add(k);
  }
  return a;
 };
 const parents=new Int32Array(nodes.length);parents.fill(-1);
 const edges=nodes.map((v,i)=>{
  check(v&&typeof v==='object'&&!Array.isArray(v),'Invalid GLB node');
  check(v.name===undefined||typeof v.name==='string'&&v.name.length<=4096,'Invalid or too long GLB node name');
  const out=readList(v.children);
  for(const k of out){
   check(parents[k]===-1,'GLB node has two parents');
   parents[k]=i;
  }
  return out;
 });
 const roots=[];
 for(let i=0;i<nodes.length;i++)if(parents[i]===-1)roots.push(i);
 let visited=0;
 function verify(k,depth){
  check(depth<=256,'GLB node depth over 256');
  visited++;
  for(const child of edges[k])verify(child,depth+1);
 }
 for(const k of roots)verify(k,1);
 check(visited===nodes.length,'GLB node cycle');
 const entries=[],ambiguous=[],attached=new Set();
 let visits=0,bytes=0,uncertain=0;
 function descend(path,ids,kind){
  visits+=ids.length;check(visits<=300000,'Too many GLB node occurrences');
  const names=new Map();
  for(const i of ids){
   const name=nodes[i].name||'';
   names.set(name,(names.get(name)||0)+1);
   bytes+=Buffer.byteLength(name);
  }
  if(names.size!==ids.length||names.has('')){
   uncertain++;
   if(ambiguous.length<64)ambiguous.push({path,unnamed:names.get('')??0,duplicate_names:[...names].filter(([v,n])=>v&&n>1).slice(0,12).map(([v,n])=>[v.slice(0,128),n])});
  }
  bytes+=Buffer.byteLength(path);
  check(path.length<=32768&&bytes<=24*1024**2,'Too much GLB path data');
  entries.push({path,kind,children:ids.map(i=>nodes[i].name??'')});
  for(const k of ids){
   const n=nodes[k];
   if(!n.name||names.get(n.name)!==1)continue; // sibling identity not provable
   const roles=['mesh','skin','camera'].filter(key=>n[key]!==undefined);
   if(n.extensions?.KHR_lights_punctual?.light!==undefined)roles.push('light');
   descend(path+'/'+ptr(n.name),edges[k],roles.join('+')||'node');
  }
 }
 for(const [i,s]of scenes.entries()){
  check(s&&typeof s==='object'&&!Array.isArray(s),'Invalid GLB scene');
  const ids=readList(s.nodes);
  for(const k of ids){check(parents[k]===-1,'Scene root has a parent');attached.add(k)}
  descend('/scenes/'+i,ids,'scene');
 }
 // Surface detached trees without inventing root order from storage indices.
 const extra=roots.filter(i=>!attached.has(i)).sort((a,b)=>{
  const x=nodes[a].name??'',y=nodes[b].name??'';return x<y?-1:x>y?1:0;
 });
 if(extra.length)descend('/detached',extra,'detached');
 return {default_scene:g.scene??null,scene_count:scenes.length,detached_roots:extra.length,node_count:nodes.length,
  checked_occurrences:visits,ambiguous_parents:uncertain,ambiguous,entries};
}
export function compareLayouts(a,b,mode){
 layoutMode(mode);
 const A=new Map(a.entries.map(x=>[x.path,x])),B=new Map(b.entries.map(x=>[x.path,x]));
 const totals={missing:0,added:0,changed_roles:0,reordered_parents:0,moved_slots:0,ambiguous_parents:a.ambiguous_parents+b.ambiguous_parents};
 const examples={missing:[],added:[],changed_roles:[],reordered_parents:[]};
 const cut=s=>s.length<321?s:s.slice(0,159)+'…'+s.slice(-159);
 function note(key,v){if(++totals[key]<=12)examples[key].push(v)}
 for(const [path,v]of A){
  const w=B.get(path);
  if(!w){note('missing',cut(path));continue}
  if(w.kind!==v.kind)note('changed_roles',{path:cut(path),before:v.kind,after:w.kind});
  if(v.children.length!==w.children.length||v.children.every((c,i)=>c===w.children[i]))continue;
  const before=new Map(v.children.map((s,i)=>[s,i]));
  if(before.size!==v.children.length||before.has('')||new Set(w.children).size!==w.children.length||w.children.some(c=>!before.has(c)))continue;
  const moves=[];let slots=0;
  for(const [i,name]of w.children.entries()){
   const from=before.get(name);if(from===i)continue;
   if(++slots<=8)moves.push({name:cut(name),from,to:i});
  }
  totals.moved_slots+=slots;
  note('reordered_parents',{path:cut(path),slots,moves});
 }
 for(const path of B.keys())if(!A.has(path))note('added',cut(path));
 const default_changed=a.default_scene!==b.default_scene;
 const uncertain=totals.ambiguous_parents>0;
 const path_diff=!!(default_changed||totals.missing||totals.added||totals.changed_roles);
 const order_diff=!!totals.reordered_parents;
 const paths_equal=path_diff?false:uncertain?null:true;
 const ordered_equal=path_diff||order_diff?false:uncertain?null:true;
 const fields=[...(path_diff?['node_paths']:[]),...(order_diff?['child_order']:[]),...(uncertain?['ambiguous_nodes']:[])];
 const failed=fields.filter(k=>mode==='ordered'||mode==='paths'&&k!=='child_order');
 return {mode,passed:!failed.length,fields,failed,paths_equal,ordered_equal,complete:!uncertain,totals,
   default_scene:[a.default_scene,b.default_scene],scenes:[a.scene_count,b.scene_count],nodes:[a.node_count,b.node_count],examples,
   scope:'Raw glTF named paths (JSON Pointer escaping), scene membership by scene index, default scene, node roles and child order. Unnamed and duplicate sibling names block strict acceptance. Scene display labels, node indices, transforms and Godot import effects are excluded.'};
}
