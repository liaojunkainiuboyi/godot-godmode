import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {atomic,fault,invalid,state} from './config.mjs';
import {checkCancelled} from './requests.mjs';

export function offset(text,pos) {
  if(!pos||![pos.line,pos.character].every(x=>Number.isSafeInteger(x)&&x>=0))invalid('Invalid LSP position');
  let start=0;
  for(let i=0;i<pos.line;i++){
    start=text.indexOf('\n',start)+1;
    if(!start)invalid('LSP line exceeds document length');
  }
  const end=text.indexOf('\n',start);
  const width=text.slice(start,end<0?undefined:end).replace(/\r$/,'').length;
  if(pos.character>width)invalid('LSP column exceeds line length');
  return start+pos.character;
}

export function workspaceEdit(p,edit,extension='.gd') {
  const operations=Object.entries(edit?.changes??{});
  for(const op of edit?.documentChanges??[]){
    if(!op.textDocument?.uri||!Array.isArray(op.edits))invalid('Only text edits are supported');
    operations.push([op.textDocument.uri,op.edits]);
  }
  const root=fs.realpathSync(p.project_path);
  const files=new Map();
  let count=0;
  for(const [uri,edits] of operations){
    const file=fs.realpathSync.native(fileURLToPath(uri));
    const rel=path.relative(root,file);
    if(rel.startsWith('..'+path.sep)||path.isAbsolute(rel)||rel.split(path.sep).some(k=>['.godot','.git'].includes(k))||
       path.extname(file).toLowerCase()!==extension)invalid('Rename outside project source refused: '+uri);
    const list=files.get(file)||[];
    list.push(...edits);files.set(file,list);
    count+=edits.length;
  }
  if(!count)throw fault('NO_SYMBOL','No rename edits returned at this position');
  if(files.size>1000||count>100000)invalid('Workspace edit exceeds budget');
  const prepared=[];
  let original;
  for(const [file,edits] of files) {
    const bytes=fs.readFileSync(file),text=bytes.toString('utf8');
    if(!Buffer.from(text).equals(bytes))invalid('Only UTF-8 sources can be renamed');
    const changes=edits.map(e=>{
      const a=offset(text,e.range.start),b=offset(text,e.range.end);
      if(a>b)invalid('Reversed rename range');
      // Roslyn can return only the changed middle of an identifier. Verify
      // the resulting whole token before applying a minimal edit.
      if(extension==='.cs'){
        const prefix=text.slice(0,a).match(/[_\p{L}\p{N}]*$/u)?.[0]??'';
        const suffix=text.slice(b).match(/^[_\p{L}\p{N}]*/u)?.[0]??'';
        return {a:a-prefix.length,b:b+suffix.length,newText:prefix+e.newText+suffix};
      }
      return {a,b,newText:e.newText};
    });
    let end=text.length, after=text;
    for(const {a,b,newText} of changes.sort((x,y)=>y.a-x.a)) {
      const old=text.slice(a,b);
      original??=old;
      if(end<b||a>=b||old!==original||newText!==p.new_name||!/^[_\p{L}][_\p{L}\p{N}]*$/u.test(old))
        throw fault('EDIT_CONFLICT','Overlapping, stale or non-identifier edits; use preview to investigate');
      after=after.slice(0,a)+newText+after.slice(b);
      end=a;
    }
    prepared.push({file,bytes,after,mode:fs.statSync(file).mode&0o777});
  }
  const result={applied:false,old_name:original,new_name:p.new_name,edit_count:count,files:prepared.map(x=>x.file),edit};
  if(!p.apply)return result;
  if(fs.existsSync(state(p,'guard'))||prepared.some(x=>!(x.mode & 0o200)))
    throw fault('READ_ONLY','Project protection or read-only file blocks rename');
  const backup=path.join(root,'.godot','godot_pipeline_refactors',randomUUID());
  for(const {file,bytes} of prepared)atomic(path.join(backup,path.relative(root,file)),bytes);
  const written=[];
  try{
    for(const item of prepared) {
      checkCancelled();
      if(!fs.readFileSync(item.file).equals(item.bytes))throw fault('EDIT_CONFLICT','File changed while preparing rename: '+item.file);
      atomic(item.file,item.after);
      written.push(item);
      fs.chmodSync(item.file,item.mode);
    }
  }catch(err){
    for(const item of written.reverse())if(fs.readFileSync(item.file,'utf8')===item.after){
      atomic(item.file,item.bytes);fs.chmodSync(item.file,item.mode);
    }
    throw fault('EDIT_CONFLICT',err.message,{backup});
  }
  return {...result,applied:true,backup};
}
