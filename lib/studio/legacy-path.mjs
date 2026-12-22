// Godot 4.4.1 DAP uses UTF-8 byte length in the header but sends by
// character count. Only the editor-facing project name changes here.
// Never remove project data or follow a link during cleanup.
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import {invalid,alive,readJSON,fault} from '../config.mjs';
import {ensureIdle} from './util.mjs';
const owner='godot-pipeline-dap-alias-v1';
const same=(a,b)=>path.relative(fs.realpathSync(a),fs.realpathSync(b))==='';
export function alias(p,o){
 const {action='open',apply=false}=o;
 const parent=path.resolve(process.env.GP_ALIAS_HOME||os.tmpdir()),source=fs.realpathSync(p.project_path);
 if(!/^[\x20-\x7e]+$/.test(parent))invalid('Choose an existing ASCII-only absolute GP_ALIAS_HOME directory');
 if(!fs.statSync(path.join(source,'project.godot'),{throwIfNoEntry:false})?.isFile())invalid('No project');
 if(action==='open'){
  const result={target:source,shared_files:true,remedy:'Use the alias as project_path for all Godot 4.4 editor, LSP and DAP calls. Close it after stopping the editor and game.'};
  if(!apply)return {...result,applied:false};
  ensureIdle(p);
  const dir=fs.mkdtempSync(path.join(parent,'gp-debug-'));
  const link=path.join(dir,'project');
  const meta=path.join(dir,'owner.json');
  try{
   fs.writeFileSync(meta,JSON.stringify({type:owner,target:source}),{flag:'wx'});
   fs.symlinkSync(source,link,process.platform==='win32'?'junction':'dir');
   if(!same(link,source))throw fault('CONFLICT','Alias target mismatch');
   return {...result,project_path:link,applied:true};
  }catch(e){
   if(fs.lstatSync(link,{throwIfNoEntry:false})?.isSymbolicLink())fs.unlinkSync(link);
   fs.rmSync(meta,{force:true});fs.rmdirSync(dir);throw e;
  }
 }
 if(action!=='close'||typeof o.alias!=='string')invalid('Expected open or close with alias');
 const link=path.resolve(o.alias),dir=path.dirname(link),meta=path.join(dir,'owner.json');
 if(path.dirname(dir)!==parent||!/^gp-debug-[a-zA-Z0-9]{6}$/.test(path.basename(dir))||path.basename(link)!=='project'||
  !fs.lstatSync(dir,{throwIfNoEntry:false})?.isDirectory()||!fs.lstatSync(meta,{throwIfNoEntry:false})?.isFile()||
  !fs.lstatSync(link,{throwIfNoEntry:false})?.isSymbolicLink())invalid('Unknown debug alias');
 const info=readJSON(meta);
 if(info?.type!==owner||info.target!==source||!same(link,source))invalid('Different alias owner or target');
 ensureIdle(p);ensureIdle({...p,project_path:link});
 const godot=path.join(source,'.godot');
 if(fs.existsSync(godot))for(const file of fs.readdirSync(godot)){
  if(/^godot_pipeline_(?:editor|runtime).*\.json$/.test(file)&&alive(readJSON(path.join(godot,file))?.pid))throw fault('BUSY','Stop the editor and game first');
 }
 if(apply){
  fs.unlinkSync(link);
  fs.unlinkSync(meta);
  if(!fs.readdirSync(dir).length)fs.rmdirSync(dir);
 }
 return {applied:apply,target:source,closed:apply&&!fs.existsSync(link)};
}
