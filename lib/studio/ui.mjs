import {invalid} from '../config.mjs';
import {str,bounded,nint,vec} from './util.mjs';
function keys(o,allowed){
 if(!o||typeof o!=='object'||Array.isArray(o)||Object.keys(o).some(k=>!allowed.split(' ').includes(k)))invalid('Choose only: '+allowed);
}
const bool=(o,k)=>{if(k in o&&typeof o[k]!=='boolean')invalid(k+' must be boolean')};
function selector(v){
 if(typeof v==='string'){str(v,'node path');return}
 keys(v,'path name text label class');
 if(!Object.keys(v).length)invalid('Select a control by exact path, name, text, label or class');
 for(const k of Object.keys(v))if(str(v[k],k).length>1024)invalid('Long selector');
}
export async function run({o,op,live}){
 if(op==='ui_audit'){
  keys(o,'root min_target include_hidden limit');
  if('root'in o)str(o.root,'root');
  if('min_target'in o)bounded(o.min_target,0,2048,'min_target');
  if('limit'in o)nint(o.limit,1,1000);
  bool(o,'include_hidden');
  return live('runtime','world.ui_audit',o);
 }
 keys(o,'steps');
 if(!Array.isArray(o.steps)||o.steps.length===0||o.steps.length>64)invalid('Choose 1..64 UI steps');
 const spec={focus:'',click:'at',type:'text replace',drag:'from to segments',key:'key shift',expect:'is wait_ms'};
 for(const s of o.steps){
  if(!Object.hasOwn(spec,s?.op)||typeof s.op!=='string')invalid('Expected focus, key, type, click, drag or expect');
  keys(s,'op target '+spec[s.op]);selector(s.target);
  if(s.op==='type'){
   if(typeof s.text!=='string'||s.text.length>512||/[\u0000-\u001f\u007f]/.test(s.text)||(!s.text&&!s.replace))invalid('Type at most 512 printable characters');
   bool(s,'replace');
  }
  if(s.op==='expect'){
   keys(s.is,'exists visible focused disabled text pressed value editable');
   if(!Object.keys(s.is).length||s.is.exists===false&&Object.keys(s.is).length!==1)invalid('Provide UI properties to verify or exists:false alone');
   for(const k of ['exists','visible','focused','disabled','pressed','editable'])bool(s.is,k);
   if('value'in s.is&&!Number.isFinite(s.is.value))invalid('Expected numeric range value');
   if('text'in s.is&&typeof s.is.text!=='string')invalid('Expected text string');
   if('wait_ms'in s)nint(s.wait_ms,0,30000);
  }
  if(s.op==='key'){
   if(!['Tab','Enter','Space','Up','Down','Left','Right','Escape','Home','End','Backspace','Delete'].includes(s.key))invalid('Expected a navigation key');
   bool(s,'shift');
  }
  if(s.op==='drag'||s.at!==undefined)for(const name of s.op==='drag'?['from','to']:['at']){
   vec(s[name],2);for(const x of s[name])bounded(x,0,1,'relative position');
  }
  if('segments'in s)nint(s.segments,1,64);
 }
 return live('runtime','qa.ui',o);
}
