// Returned only on an explicit schema request. Keep the initial inventory small.
// These are call hints. Live validators still enforce files, state, locks and budgets.
const bool={type:'boolean'},text={type:'string',minLength:1},num={type:'number'};
const integer=(minimum,maximum)=>({type:'integer',minimum,maximum});
const range=(minimum,maximum)=>({type:'number',minimum,maximum});
const object=(properties,required=[],extra=false)=>({type:'object',properties,required,additionalProperties:extra});
const items=(item,minItems,maxItems)=>({type:'array',items:item,minItems,maxItems});
const choice=(...values)=>({type:'string',enum:values});
const vector=items(num,3,3);
const file={...text,description:'Embedded GLB. Absolute path or res:// path in the target project.'};
const dir={...text,description:'Absolute, writable directory outside the project.'};
const pin={type:'string',pattern:'^[A-Fa-f0-9]{64}$'};
const hierarchy=choice('report','paths','ordered');
const pair=object({name:text,reference:file,file,reference_sha256:pin,sha256:pin},['name','reference','file']);
const camera=object({name:text,direction:vector,focus:items(range(-.5,.5),3,3),scale:range(.04,3)},['name','direction']);
const rendering={size_px:integer(128,1536),renderer:choice('gl_compatibility','forward_plus','mobile'),views:items(camera,1,12),tolerance:integer(0,255),max_diff_ratio:range(0,1)};
const pose={samples:integer(2,601),tolerance:range(0,1),time_tolerance:range(0,1),strict_paths:bool,require_motion:bool};
const map=(names,v)=>Object.fromEntries(names.split(' ').map(n=>[n,v]));
const budget=object({
 ...map('max_bytes max_triangles max_vertices max_materials max_image_size max_bones min_images',integer(0,Number.MAX_SAFE_INTEGER)),
 ...map('require_uv require_normals require_tangents require_morph_names require_skin',bool),
 ...map('allowed_extensions required_extensions required_morphs required_bones required_animations',items(text,0,512))
});
const target=object({path:text,props:items(text,1,128)},['path','props']);
const targets={...items(target,1,128),description:'At most 128 distinct node-property pairs across all targets.'};
const instances={...items(text,2,8),uniqueItems:true};
const sampling={targets,tolerance:range(0,1e6)};
const live={...sampling,wait_ms:integer(0,120000),interval_ms:integer(16,10000),stable:integer(1,120)};
const network={...live,path:text,topology:choice('full','star'),authority:text};
const json={oneOf:[{...text,description:'Absolute path to public JSON.'},{type:'object'}]};
const trace={...sampling,tape:json,frames:integer(1,3600),reseed:bool,samples:bool};
const timeSource={anyOf:[{required:['frames']},{required:['tape']}]};
const player=object({instance:text,user_args:items({type:'string'},0,32),scene:text,language:text,seed:{type:'integer'},max_fps:{type:'integer'}},['instance']);
const bridge={port:integer(1,65535),blender_pid:integer(1,2147483647)};
const exchange={...bridge,dir,label:text,animations:bool,preview:bool,blend_copy:bool,tangents:bool,budget};
const handoff={...exchange,file,hierarchy,edits:object({material:text,base_color:items(range(0,1),4,4),metallic:range(0,1),roughness:range(0,1)}),names:{type:'array',items:text},collection:text};
// The three selector entry points share a schema. Field combinations
// (group sort keys, types and total filter budget) are checked again at run time.
const column=choice('path','name','class','parent','script','source','instance','asset','asset_root','engine_path','declared_script','mesh_resource','shape_resource','depth','children','index','line','declarations','declared');
const condition=object({field:column,op:choice('eq','ne','in','contains','starts_with','ends_with','under','lt','lte','gt','gte'),
 value:{description:'Match the column type. Null is allowed with eq, ne or in. Use a 1..32 element array for in. Text predicates are case insensitive. under includes the exact path and its descendants.'}},['field','op','value']);
const select={...object({fields:items(column,1,19),where:items(condition,1,16),any:items(condition,1,16),group_by:items(column,0,4),
 order_by:items(object({field:choice(...column.enum,'count'),desc:bool},['field']),1,4),format:choice('object','array')}),
 description:'Read nodes. Every where and one of any (if supplied) must match. Use fields or group_by, never both. group_by:[] counts matches. Sort grouped rows by a group key or count. format:array uses the returned columns. One query has at most 16 filters.'};
const page={select,offset:integer(0,75000),limit:integer(1,10000),expected_snapshot:pin};
const liveNodes={...page,max_depth:integer(0,48),source_scene:{...text,description:'Optional project .tscn. Link source declarations by exact relative paths. The root must match. Do not combine with root.'}};
const options={
 'project.catalog':{type:'object',anyOf:[object({group:text}),object({query:{type:'string',maxLength:160},schema:bool,offset:integer(0,Number.MAX_SAFE_INTEGER),limit:integer(1,32),directory:bool,stats:bool})]},
 'project.discover':object({dir:text,depth:integer(0,30),limit:integer(1,10000),version:text,nested:bool}),
 'project.inspect':object({path:text,query:text,expand_instances:bool,...page},['path'],true),
 'workshop.state':object({activity_limit:integer(0,512),...liveNodes},[],true),
 'world.inspect':object({query:text,path:text,root:text,...liveNodes},[],true),
 'project.bridge':object({action:choice('status','install','remove'),apply:bool,with_runtime_autoload:bool,expected:pin},[],true),
 'blender.audit':{...object({files:items(file,1,2000),folder:text,limit:integer(1,500),budget}),oneOf:[{required:['files']},{required:['folder']}]},
 'blender.compare':{type:'object',oneOf:[
    object({reference:file,file,budget,hierarchy},['reference','file']),
    object({pairs:items(pair,1,100),dir,budget,hierarchy,limit:integer(1,100),pose_check:object(pose),
       appearance_checks:items(object(rendering),1,3),reject_changes:{type:'array',items:text,uniqueItems:true}},['pairs'])
 ]},
 'blender.status':object(bridge,[],true),
 'blender.job':object({...bridge,id:text},['id'],true),
 'blender.inspect':object({...bridge,names:{type:'array',minItems:1,items:text},collection:text},[],true),
 'blender.export':object({...exchange,names:{type:'array',items:text},collection:text},['dir'],true),
 'blender.roundtrip':object({...handoff,reconcile:{...object({sha256:pin,image_names:bool,node_order:bool,shading:bool,
    split:{...object({mesh:text,mesh_index:integer(0,1023),primitive:integer(0,99999)},['primitive']),oneOf:[{required:['mesh']},{required:['mesh_index']}]},light_requirement:bool},['sha256']),
    description:'No edits. Pin the authored GLB. Only automatically verified candidates are returned. split requires shading. Select a mesh by exact unique mesh name or zero-based mesh_index, and specify a zero-based primitive. Shading and splitting are limited to unskinned triangles without morph targets. Other controls are independent. The output is staged outside the game.'}},['dir','file'],true),
 'blender.send':object({...handoff,target:text,scene:text,node_name:text,apply:bool,preserve_source:bool,verify:bool,
    map_anisotropy:bool,expected:pin,replace:bool,appearance_check:object(rendering),pose_check:object({...pose,clip:text})},['dir','target','node_name'],true),
 'blender.receive':object({...bridge,dir,path:text,label:text,keep:bool,evaluated:bool,allow_loss:bool,blend_copy:bool},['path','dir'],true),
 'review.asset_views':{type:'object',oneOf:[object({...rendering,file,reference:file,dir},['file']),
   object({...rendering,pairs:items(object({name:text,file,reference:file},['name','file']),1,100),dir},['pairs'])]},
 'world.observe':object({targets,since:{type:'string',pattern:'^[0-9a-f]{64}$'},remember:bool},['targets']),
 'qa.animation':object({...pose,file,reference:file,clip:text,imported:bool},['file']),
 'qa.trace':{...object({...trace,reference:json},['targets']),...timeSource},
 'qa.lockstep':{...object({...trace,instances},['instances','targets']),...timeSource},
 'qa.compare_trace':object({reference:json,actual:json,tolerance:sampling.tolerance},['reference','actual']),
 'qa.converge':object({...live,instances},['instances','targets']),
 'qa.multiplayer':object({...network,instances},['instances']),
 'qa.session':object({...network,players:items(player,2,8)},['players'])
};
export function optionHints(route,description){
 const hint=options[route]??{type:'object'};
 return {...hint,description};
}
