// The standard catalog and two-tool mode share this read-only search.
// Work is still submitted via the ordinary authorization and request scheduler.
import {inventory,permitted} from './access.mjs';
import {commands,fields,globalOptions} from './commands.mjs';
import {contractDescription} from './studio.mjs';
import {createSearch,intentLabel} from './discovery-search.mjs';
import {capabilityDirectory,searchMetrics} from './discovery-support.mjs';
import {guidanceEnabled,operationGuide,workflowFor} from './guidance.mjs';
import {queryGuard} from './discovery-retry.mjs';
import {tools} from './toolbox.mjs';
import {invalid} from './config.mjs';
import {optionHints} from './find-options.mjs';

const object=x=>!!x&&typeof x==='object'&&!Array.isArray(x);
// Clients often know the advertised tool and op but not the internal route.
// Resolve only unambiguous pairs from the visible inventory. Dispatch continues
// to require a canonical route and never accepts these query spellings.
function namedOperation(index,query){
 const key=query.toLowerCase();
 // A typed tool ID must not be interpreted as prose if absent. This also
 // keeps an unknown custom tool from being mapped to an unrelated command.
 if(/^godot_\w+$/.test(key))return index.some(r=>r.tool.toLowerCase()===key)?null:[];
 const match=/^([a-z]\w*)(?:\s*[.:/]\s*|\s+op\s*=\s*)([a-z]\w*)$/u.exec(key);
 if(!match)return null;
 const [,name,op]=match;
 const candidates=index.filter(r=>r.op===op&&(name===r.tool||name===r.tool.slice(6)||r.route.startsWith(name+'.')));
 if(candidates.length!==1)return name.startsWith('godot_')||!key.includes('.')?[]:null;
 const r=candidates[0];
 return [{r,confidence:'exact',matched_terms:[r.route]}];
}
function unpack({spec,route,op,contract:description}){
 if(!Object.hasOwn(commands,route)||spec.name.startsWith('godot_custom_'))return spec.inputSchema;
 const keys=new Set([...globalOptions,...fields(route)]);
 if(spec.name.endsWith('_capture'))keys.add('embed_image');
 if(spec.name==='godot_editor_capture')for(const k of ['pos','rot','look_at'])keys.add(k);
 const properties=Object.fromEntries(Object.entries(spec.inputSchema.properties).filter(([key])=>keys.has(key)));
 if(properties.options&&description)properties.options=optionHints(route,description);
 if(description||/^(install|uninstall|status|doctor|script\.|lsp\.|debug\.|runtime\.(launch|stop|instances)|editor\.(launch|quit))/.test(route))delete properties.idempotency_key;
 const required=commands[route].split(' ').filter(k=>k.startsWith('!')).map(k=>k.slice(1)).filter(k=>Object.hasOwn(properties,k));
 if(op){properties.op={type:'string',const:op};required.unshift('op')}
 return {type:'object',properties,required,additionalProperties:false};
}
export function compact(profile='full',provided=null){
 if(process.env.GP_TOOLSETS&&!provided)throw Error('Choose GP_DISCOVERY=search or GP_TOOLSETS separately');
 const visible=provided??inventory(profile),index=[];
 const add=(spec,op)=>{
  const tool=spec.name,canonical=tools.get(tool).route(op?{op}:{});
  if(typeof canonical!=='string'||!canonical||!permitted(profile,canonical))return;
  const custom=tool.startsWith('godot_custom_');
  const route=custom?tool:canonical;
  const [group,verb]=route.split('.');
  const contract=custom?null:contractDescription(profile,group,verb);
  const intent=intentLabel(profile,route);
  const hint=contract??(custom?spec.description:(Object.hasOwn(commands,route)?fields(route):[]).filter(k=>Object.hasOwn(spec.inputSchema.properties,k)).join(' '));
  const description=contract??(op?intent.split(' · ').at(-1)+(hint?'. Fields: '+hint:''):spec.description);
  index.push({tool,route,op,intent,description,contract,hint,spec});
 };
 for(const s of visible){
  if(!tools.has(s.name))continue;
  const names=s.name.startsWith('godot_custom_')?null:s.inputSchema.properties.op?.enum;
  if(names)for(const op of names)add(s,op);else add(s);
 }
 const read=profile==='read';
 const specs=[
  {name:'godot_find',description:'Search authorized operations in Chinese or English. Weak hits auto-retry and include a grouped bilingual directory. Use exact route with schema=true for arguments. stats=true adds anonymous counts.',
   inputSchema:{type:'object',properties:{query:{type:'string',maxLength:160},schema:{type:'boolean'},limit:{type:'integer',minimum:1,maximum:32},offset:{type:'integer',minimum:0},directory:{type:'boolean'},stats:{type:'boolean'}},additionalProperties:false},
   annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false}},
  {name:'godot_dispatch',description:'Call one exact route returned by godot_find. Supply args from its schema. The server applies the selected project and permission profile. '+(read?'Read only.':'May modify project or runtime state.'),
   inputSchema:{type:'object',properties:{route:{type:'string'},args:{type:'object'}},required:['route','args'],additionalProperties:false},
   annotations:{readOnlyHint:read,destructiveHint:!read,idempotentHint:false,openWorldHint:profile==='full'}}
 ];
 const table=new Map();
 for(const r of index){
  if(table.has(r.route))throw Error('Ambiguous discovery route '+r.route);
  table.set(r.route,r);
 }
 const search=createSearch(index,profile);
 // Report limits of the connection, never whether a guessed private name exists.
 const names=new Set(visible.map(s=>s.name));
 const filtered=!!provided&&inventory(profile).some(s=>!names.has(s.name));
 const localMetrics=searchMetrics();
 function find({query='',limit=6,offset=0,schema=false,directory,stats=false,...more}={},metrics=localMetrics){
  if(Object.keys(more).length||typeof query!=='string'||query.length>160||typeof schema!=='boolean'||!Number.isSafeInteger(offset)||offset<0||!Number.isInteger(limit)||limit<1||limit>32||
     typeof stats!=='boolean'||(directory!==undefined&&typeof directory!=='boolean'))invalid('Check query, limit, offset, schema, directory and stats');
  const literal=query.normalize('NFKC').trim().replace(/^(?:(?:godot +)?(?:command|operation|tool|route)\b|操作名?|工具名?|命令|路由)\s*:?\s*(?=(?:godot_\w+|[a-z]\w*\.[a-z]\w*)$)/iu,'');
  const primary=namedOperation(index,literal)??search(literal);
  const initial=primary[0]?.confidence??'none';
  const browsing=initial==='browse';
  const weak=initial==='low'||initial==='none';
  // Decide on the complete ranking before slicing: changing limit, offset
  // or schema must never skip, duplicate or reorder a candidate.
  const attempted=weak&&search.canRetry(literal,primary);
  const found=attempted?search.retry(literal,primary):primary;
  const previous=attempted?new Set(primary.map(x=>x.r.route)):null;
  const added=attempted?found.filter(x=>!previous.has(x.r.route)).length:0;
  const missing=filtered?'toolset_scope':profile!=='full'?'restricted_scope':'no_match';
  const reason=browsing?'browse':!found.length?missing:added?'expanded':weak?'weak_match':'matched';
  const recovery={attempted,primary_count:primary.length,initial_confidence:initial,added,
   removed:primary.length+added-found.length,first_changed:!!primary.length&&primary[0].r.route!==found[0]?.r.route,reason};
  if(!offset)metrics.count(query,primary,found,recovery);
  const includeDirectory=offset===0&&(directory??(weak||browsing&&!schema));
  // Always include the full directory for empty results and explicit browsing.
  const reuse=includeDirectory&&weak&&metrics.reuseDirectory?.()&&directory===undefined&&found.length>0;
  const guiding=!offset&&guidanceEnabled()&&!browsing;
  const guide=guiding&&schema&&initial==='exact'?operationGuide(found[0].r.route):undefined;
  const workflow=guiding&&initial!=='exact'&&found.length&&search.canRetry(literal,[])
   ?workflowFor(literal,found,table,queryGuard(literal)):undefined;
  const selected=found.slice(offset,offset+limit).map(({r,confidence,matched_terms})=>({
   route:r.route,tool:r.tool,...(r.op?{op:r.op}:{}),description:r.description,intent:r.intent,
   confidence,matched_terms,...(schema?{args:unpack(r)}:{}),...(guide?{guide}:{})
  }));
  const confidence=found[0]?.confidence??'none';
  const has_more=offset+limit<found.length;
  const relevant=browsing?[]:found.filter(x=>x.score===undefined||x.score>=found[0].score*.42).slice(0,5).map(x=>x.r.route);
  // Return a compact, complete escape hatch rather than inventing an operation.
  // All names and hints come from this same profile/toolset snapshot.
  return {ok:true,profile,search_revision:4,available:index.length,count:found.length,
   ...(workflow?{workflow}:{}),
   items:selected,next_offset:has_more?offset+limit:null,has_more,confidence,
   scope:{profile_restricted:profile!=='full',toolsets_filtered:filtered},recovery,
   ...(stats?{quality:metrics.snapshot()}:{}),
   suggested_queries:found.length?relevant.slice(0,3):[''],related_routes:relevant.slice(1),
   fallback_used:weak||!!found[0]?.typo,
   ...(weak?{browse:{query:'',limit:32,offset:0}}:{}),
   ...(!found.length||(browsing||weak)&&!schema&&!offset?{route_index:[...table.keys()]}:{}),
   ...(reuse?{directory_ref:{query:"",limit:1,directory:true}}:includeDirectory?{directory:capabilityDirectory(index)}:{})};
 }
 function resolve(name,args,metrics){
  if(!object(args))invalid('Expected object arguments');
  if(name==='godot_find')return {answer:find(args,metrics)};
  if(name!=='godot_dispatch'||typeof args.route!=='string'||!table.has(args.route)||!object(args.args)||Object.keys(args).some(k=>!['route','args'].includes(k)))invalid('Use a permitted route from godot_find');
  const r=table.get(args.route),body={...args.args};
  if(!r.tool.startsWith('godot_custom_')){
   if('op'in body&&(!r.op||body.op!==r.op))invalid('The operation must match the route');
   if(r.op)body.op=r.op;
  }
  return {name:r.tool,args:body};
 }
 return {specs,resolve,find,has:route=>table.has(route)};
}
