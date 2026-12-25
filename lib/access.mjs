import {describeTools} from './agent-guide.mjs';
import {tools} from './toolbox.mjs';
import {recipes} from './studio/engine-edits.mjs';
import {fault} from './config.mjs';

const reads=new Set(('project.catalog project.index project.analyze project.impact project.inspect project.search project.audit project.recipes project.addons project.history '+
 'scene.tree node.get signal.list resource.list editor.status editor.logs runtime.status runtime.instances runtime.tree runtime.contacts runtime.raycast runtime.get_prop runtime.logs runtime.perf runtime.ui_tree runtime.profile_status runtime.record_status '+
 'world.inspect world.survey world.navigation world.map world.route world.scan world.asset world.overlap world.support review.materials workshop.state workshop.dialogs workshop.shortcuts').split(' '));
const play=new Set(('runtime.input runtime.ui_click runtime.pause runtime.step runtime.assert runtime.wait runtime.seed runtime.step_until runtime.timescale').split(' '));
export function permitted(profile,route){
 return profile==='full'||reads.has(route)||profile==='play'&&play.has(route);
}
export function inventory(profile='full'){
 const result=[];
 for(const t of tools.values()){
  if(profile==='full'){result.push(t.spec);continue}
  const spec=structuredClone(t.spec),prop=spec.inputSchema.properties;
  if(prop.op){
   prop.op.enum=prop.op.enum.filter(op=>permitted(profile,t.route({op})));
   if(!prop.op.enum.length)continue;
   if(!prop.op.enum.includes(prop.op.default)){
    delete prop.op.default;
    if(!spec.inputSchema.required.includes('op'))spec.inputSchema.required.push('op');
   }
  }else if(!permitted(profile,t.route({})))continue;
  for(const k of ['report_path','godot','file','output_path','diff_path','tape_path','idempotency_key'])delete prop[k];
  const ro=profile==='read'||!(prop.op?.enum??[null]).some(op=>play.has(t.route({op})));
  spec.annotations={readOnlyHint:ro,destructiveHint:!ro,idempotentHint:ro,openWorldHint:false};
  spec.description=spec.name+' ('+profile+' access) '+(prop.op?prop.op.enum.join(', '):'inspect');
  result.push(spec);
 }
 return process.env.GP_GUIDANCE==='off'?result:describeTools(result);
}
const denied=()=>{throw fault('FORBIDDEN','Not allowed by the active project or permission profile')};
export function authorize(profile,route,args){
 if(!permitted(profile,route))denied();
 if(profile==='full')return;
 if(['report_path','godot','file','output_path','diff_path','tape_path','idempotency_key'].some(k=>Object.hasOwn(args,k)))denied();
 const opts=args.options;
 if(opts&&['apply','dir','engine_dependencies','report_path','file','output_path','source','new_uid','edits'].some(k=>Object.hasOwn(opts,k)))denied();
 if(route==='project.inspect'&&/(?:credential|password|secret|private_key|\.env)/i.test(opts?.path??''))denied();
 if(route==='runtime.get_prop'&&['script','token','server','key','_gp'].includes(args.prop))denied();
}
export const prompts=recipes.map(r=>({
 name:'godot-pipeline.recipe.'+r.name,description:r.description,
 arguments:[{name:'path',description:'Godot res:// path for a new '+r.kind,required:true},{name:'params',description:'Recipe parameters as JSON'}]
}));
export function prompt(params){
 const r=prompts.find(x=>x.name===params.name);
 if(!r||typeof params.arguments?.path!=='string')throw Object.assign(new Error('Unknown prompt or missing path'),{rpcCode:-32602});
 let options;
 try{options=JSON.parse(params.arguments.params??'{}')}catch{throw Object.assign(new Error('Expected JSON params'),{rpcCode:-32602})}
 const payload={op:'recipe',options:{name:r.name.split('.').at(-1),path:params.arguments.path,params:options,apply:false}};
 return {description:r.description,messages:[{role:'user',content:{type:'text',text:'Preview with godot_project using '+JSON.stringify(payload)+'. Check the saved and reloaded node count, preserve existing content and use the returned hash for any authorized replacement.'}}]};
}
