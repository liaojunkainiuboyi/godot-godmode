// Optional native pass for dependencies which are only known to an importer
// or stored inside a binary Godot resource. Never open or import the original.
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import {fault,godot,root,readJSON} from '../config.mjs';
import {sha,exec,unique,receipt,cloneProject,projectPath,under} from './util.mjs';
import {checkCancelled} from '../requests.mjs';

export async function imported(p,o,records,byUID,issues){
 const dir=unique(o.dir??os.tmpdir(),'godot-dependencies');
 const folder=path.join(dir,'project');
 const entries=[],skipped=[];
 try{
  const copy=cloneProject(p,folder,true);
  // A SceneTree script can query dependencies on disk without opening the
  // user's main scene, registering their autoloads or enabling their plugins.
  fs.writeFileSync(path.join(folder,'project.godot'),'config_version=5\n[application]\nconfig/name="DependencyReader"\n');
  for(const row of records.values()){
   if(!/\.(?:tscn|scn|res|tres|glb|gltf|fbx|obj|dae|blend|meshlib|material|anim|translation)$/i.test(row.path))continue;
   const file=projectPath(copy,row.path);
   if(sha(file)!==row.sha256)throw fault('CONFLICT','Asset changed before dependency scan '+row.path);
   if(/\.(?:glb|gltf|fbx|obj|dae|blend)$/i.test(row.path)){
    const metadata=file+'.import';
    const src=fs.statSync(metadata,{throwIfNoEntry:false})?.isFile()&&fs.readFileSync(metadata,'utf8');
    const dest=src&&src.match(/^path(?:\.[a-z0-9_]+)?="(res:\/\/\.godot\/imported\/[^"]+)"/mi)?.[1];
    if(!dest||!fs.statSync(projectPath(copy,dest,true),{throwIfNoEntry:false})?.isFile()){
     skipped.push(row.path);continue;
    }
   }
   entries.push(row.path);
  }
  const input=receipt(path.join(dir,'inputs.json'),entries);
  const output=path.join(dir,'deps.json');
  const run=await exec(godot(p),['--headless','--path',folder,'--script',path.join(root,'lib','studio','dependencies.gd'),'--',input,output],{cwd:folder,timeout:p.timeout});
  const data=readJSON(output);
  if(run.exit||!data?.table||data.table.length!==entries.length||/(?:^|\n)(?:SCRIPT )?ERROR:/m.test(run.log))
   throw fault('DEPENDENCY_SCAN','Godot could not resolve the staged resource graph',run.log.slice(0,1400));
  let count=0,unresolved=0;
  for(const [i,row]of data.table.entries()){
   if(i%40===0)checkCancelled();
   if(row.path!==entries[i]||!Array.isArray(row.refs))throw fault('DEPENDENCY_SCAN','Unexpected dependency result');
   const record=records.get(row.path);
   if(row.uid){
    if(!byUID.has(row.uid))byUID.set(row.uid,new Set());
    byUID.get(row.uid).add(row.path);
    record.uid??=row.uid;
   }
   const targets=new Set();
   for(const ref of row.refs){
    const key=ref.path?.startsWith('res://')?ref.path:ref.uid;
    if(!key||key.startsWith('res://.godot/')){
     unresolved++;continue;
    }
    if(ref.uid&&ref.path&&ref.fallback&&ref.path!==ref.fallback)
     issues.push({kind:'engine_uid_redirect',path:row.path,uid:ref.uid,from:ref.fallback,to:ref.path});
    targets.add(key);
   }
   record.engine_dependencies=[...targets];
   count+=targets.size;
   record.raw=[...new Set([...(record.raw??[]),...targets])];
  }
  return {version:data.engine,scanned:entries.length,references:count,unresolved,skipped_count:skipped.length,skipped:skipped.slice(0,o.limit??60),complete:!skipped.length&&!unresolved};
 }finally{
  if(under(dir,folder)&&path.basename(dir).startsWith('godot-dependencies-')&&!fs.lstatSync(dir).isSymbolicLink())fs.rmSync(dir,{recursive:true,force:true,maxRetries:4});
 }
}
