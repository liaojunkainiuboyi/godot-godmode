import fs from 'node:fs';
import path from 'node:path';
import {source,installed,patch,invalid,fault,read,addon} from '../config.mjs';
import {commit} from './journal.mjs';
import {projectPath,sha,exists,hash,resource} from './util.mjs';

export function bridge({p,o}){
 const action=o.action??'status';
 if(!['status','install','remove'].includes(action))invalid('Expected status, install or remove');
 if(o.with_runtime_autoload!=null&&typeof o.with_runtime_autoload!=='boolean')invalid('Expected boolean with_runtime_autoload');
 const before=installed(p),files=[],entries=[],plan=[];
 const project=projectPath(p,'project.godot'),text=read(project);
 const dir=projectPath(p,addon);
 const unowned=fs.existsSync(dir)?new Set(fs.readdirSync(dir)):new Set();
 for(const file of fs.readdirSync(source).filter(n=>/\.(gd|cfg|tscn)$/.test(n)).sort()){
  const src=path.join(source,file),rel=addon+'/'+file,dest=projectPath(p,rel);
  const current=exists(dest)?sha(dest):null,bytes=fs.readFileSync(src),expected=hash(bytes);
  const state=!current?'missing':current===expected?'current':'modified';
  files.push({path:resource(p,dest),state,current,expected});
  entries.push([file,current]);unowned.delete(file);
  if(action==='install'&&state!=='current')plan.push({path:rel,expected:current,data:bytes});
  if(action==='remove'&&state==='current')plan.push({path:rel,expected:current,data:null});
  const sidecar=projectPath(p,rel+'.uid');
  if(exists(sidecar)&&/^uid:\/\/[a-z0-9]+\s*$/.test(read(sidecar))){
   unowned.delete(file+'.uid');const uid=sha(sidecar);entries.push([file+'.uid',uid]);
   if(action==='remove'&&state==='current')plan.push({path:rel+'.uid',expected:uid,data:null});
  }
 }
 const digest=hash(JSON.stringify([entries,hash(text)]));
 const modified=files.filter(f=>f.state==='modified').map(f=>f.path);
 const status={before,digest,files,missing:files.filter(f=>!f.current).length,modified,unmanaged:Array.from(unowned)};
 if(action==='status')return {...status,current:before.enabled&&files.every(f=>f.state==='current')};
 const next=patch(text,action==='remove',o.with_runtime_autoload);
 if(next!==text)plan.push({path:'project.godot',expected:hash(text),data:Buffer.from(next)});
 if(o.apply&&plan.length&&(o.expected!=null||action==='remove'||modified.length)&&o.expected!==digest)throw fault('CONFLICT','Review project.bridge status and pass its digest',{digest,modified});
 const tx=commit(p,plan,{label:'Bridge '+action,apply:o.apply});
 return {...status,transaction:tx,after:installed(p),applied:tx.applied,preserved:action==='remove'?modified:[]};
}
