import {recipes} from './studio/engine-edits.mjs';
const invalid=()=>{throw Object.assign(new Error('Choose a known recipe prompt and path or params'),{rpcCode:-32602})};
export function recipeCompletion({ref,argument}){
 if(ref?.type!=='ref/prompt'||typeof ref.name!=='string'||typeof argument?.value!=='string')invalid();
 const recipe=recipes.find(r=>'godot-pipeline.recipe.'+r.name===ref.name);
 if(!recipe)invalid();
 let values;
 if(argument.name==='path'){
  const dir=recipe.kind==='scene'?'scenes':'resources',name=recipe.name+(recipe.kind==='scene'?'.tscn':'.tres');
  values=['res://'+dir+'/'+name,'res://'+name];
 }else if(argument.name==='params'){
  const defaults=recipe.name.startsWith('animation_')?[{clips:['Idle','Walk','Run']}]:
    recipe.name.startsWith('particles')?['fire','smoke','sparks','rain','snow','explosion'].map(preset=>({preset})):
    recipe.name.startsWith('body')?[{dynamic:true},{dynamic:false}]:[];
  values=[{},...defaults].map(v=>JSON.stringify(v));
 }else invalid();
 values=values.filter(v=>v.toLowerCase().startsWith(argument.value.toLowerCase()));
 return {completion:{values,total:values.length,hasMore:false}};
}
