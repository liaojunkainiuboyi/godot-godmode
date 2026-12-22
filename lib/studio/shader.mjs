import path from 'node:path';
import {root,godot,invalid} from '../config.mjs';
import {exec,projectPath,resource,exists,sha} from './util.mjs';

export async function compile({p,o}){
 const f=projectPath(p,o.file);
 if(!exists(f)||!f.toLowerCase().endsWith('.gdshader'))invalid('Supply a project .gdshader');
 const args=['--path',p.project_path,'--resolution','256x256','--no-header','--script',path.join(root,'lib/studio/shader_check.gd')];
 if(o.renderer){
  if(!['forward_plus','gl_compatibility','mobile'].includes(o.renderer))invalid('Invalid renderer');
  args.push('--rendering-method',o.renderer);
 }
 const res=await exec(godot(p),[...args,'--',resource(p,f)],{timeout:p.timeout});
 const marker=res.log.match(/^GP_SHADER (.+)$/m);
 const result=marker?JSON.parse(marker[1]):null;
 const diagnostics=res.log.split(/\r?\n/).flatMap((line,i,lines)=>{
  if(!/\b(?:ERROR|WARNING):|^\s*(?:SHADER ERROR|SCRIPT ERROR)/.test(line))return [];
  const loc=lines[i+1]?.trim();
  const match=/:(\d+)\)?\s*$/.exec(loc||'');
  return [{kind:line.includes('WARNING')?'warning':'error',text:line.trim(),location:loc,line:match?+match[1]:undefined}];
 });
 const passed=res.exit===0&&!!result?.valid_rid&&result.frames>0&&!diagnostics.some(d=>d.kind==='error');
 const summary={passed,exit:res.exit,file:resource(p,f),sha256:sha(f),...result,diagnostics};
 return {...summary,full_report:{...summary,compiler_log:res.log}};
}
