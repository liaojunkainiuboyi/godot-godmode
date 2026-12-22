import fs from 'node:fs';
import path from 'node:path';
import {invalid,fault,state} from '../config.mjs';
import {projectPath,resource,list,exists,hash} from './util.mjs';

const mapped={String:'string',int:'integer',float:'number',bool:'boolean',Dictionary:'object',Array:'array'};
const signature=/^static\s+func\s+([a-zA-Z]\w*)\s*\(([^()]*)\)\s*->\s*(String|int|float|bool|Dictionary|Array|void)\s*:\s*(?:#.*)?$/;
const args=/^([a-zA-Z]\w*)\s*:\s*(String|int|float|bool|Dictionary|Array)$/;
export function extensionList(p){
 const base=projectPath(p,'mcp_tools'),entries=[],warnings=[];
 if(!fs.existsSync(base)||!fs.statSync(base).isDirectory())return {entries,warnings};
 const files=list(base,{project:true}).filter(f=>f.endsWith('.gd'));
 if(files.length>128)invalid('Too many extension scripts');
 for(const f of files){
  const file=resource(p,f);
  if(!exists(f)||fs.statSync(f).size>256*1024){warnings.push({file,reason:'oversized'});continue}
  const code=fs.readFileSync(f),source=code.toString('utf8').replace(/^\uFEFF/,'');
  const lines=source.split(/\r?\n/);
  if(!source.includes('## @mcp_tool'))continue;
  if(!/^extends RefCounted\s*$/m.test(source)||/'''|"""/.test(source)){
   warnings.push({file,reason:'Use a plain RefCounted module without multiline string literals'});continue;
  }
  for(let i=0;i<lines.length;i++){
   const marker=lines[i].match(/^##\s+@mcp_tool(?:\s+(.+))?\s*$/);if(!marker)continue;
   const fn=lines[i+1]?.match(signature);
   const parts=fn?.[2].trim()?fn[2].split(',').map(t=>t.trim().match(args)):[];
   if(!fn||fn[1].length>44||parts.some(item=>!item)||new Set(parts.map(item=>item[1])).size!==parts.length||parts.length>32){
    warnings.push({file,line:i+1,reason:'Expected typed static func with simple JSON arguments'});continue;
   }
   const properties=Object.fromEntries(parts.map(([,k,gd])=>[k,{type:mapped[gd]}]));
   const name='godot_custom_'+fn[1];
   if(entries.some(row=>row.name===name))throw fault('CONFLICT','Duplicate extension '+name);
   const schema={type:'object',properties,required:Object.keys(properties),additionalProperties:false};
   entries.push({name,description:String(marker[1]??fn[1]).slice(0,480),file,line:i+2,entry:fn[1],sha256:hash(code),returns:fn[3],inputSchema:schema});
  }
 }
 if(entries.length>128)invalid('Too many extension tools');
 return {entries,warnings};
}
export async function invoke(p,o,execute){
 const row=extensionList(p).entries.find(x=>x.name===o.name);
 if(!row)invalid('Unknown project extension');
 const input=o.input??{};
 if(typeof input!=='object'||!input||Array.isArray(input)||Object.keys(input).some(k=>!Object.hasOwn(row.inputSchema.properties,k)))invalid('Unexpected extension arguments');
 const positional=row.inputSchema.required.map(key=>{
  const type=row.inputSchema.properties[key].type,v=input[key];
  if(!Object.hasOwn(input,key)||!(type==='integer'?Number.isSafeInteger(v):type==='number'?Number.isFinite(v):type==='array'?Array.isArray(v):type==='object'?typeof v==='object'&&v!==null&&!Array.isArray(v):typeof v===type))invalid('Expected '+type+' for '+key);
  return v;
 });
 if(!o.apply)return {applied:false,extension:row};
 if(o.expected!==row.sha256)throw fault('CONFLICT','Review the extension source before invoking it');
 if(fs.existsSync(state(p,'guard')))throw fault('BUSY','Protected project cannot invoke extension tools');
 const result=await execute('editor.run_script',{project_path:p.project_path,file:row.file,entry:row.entry,args:positional,expected:row.sha256,timeout:p.timeout});
 return {applied:true,extension:row.name,sha256:row.sha256,...result};
}

// Direct discovery requires explicit startup opt-in. The hash is captured
// when the tool inventory is advertised. Changed modules require a restart.
export function registerExtensions(tools,execute){
 const project=process.env.GP_EXTENSION_PROJECT;
 if(!project||process.env.GP_PROFILE&&process.env.GP_PROFILE!=='full')return;
 if(!path.isAbsolute(project)||!exists(path.join(project,'project.godot')))invalid('GP_EXTENSION_PROJECT must name an existing trusted Godot project');
 const p={project_path:fs.realpathSync(project),timeout:30000};
 for(const row of extensionList(p).entries){
  const spec={name:row.name,description:'Trusted project script '+row.file+' · '+row.description,inputSchema:row.inputSchema,
   annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:false,openWorldHint:true}};
  tools.set(row.name,{spec,scope:p,route:()=>'workshop.invoke',run:input=>invoke(p,{input,name:row.name,expected:row.sha256,apply:true},execute)});
 }
}
