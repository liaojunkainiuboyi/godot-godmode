// Opt-in protection for source files during an editor or import session.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { alive, atomic, fault, readJSON, state } from './config.mjs';

function restore(p,guard) {
  const file=state(p,'guard');
  if(readJSON(file)?.id!==guard.id) return;
  for(const [i,name] of guard.files.entries()) {
    const full=path.resolve(p.project_path,name);
    const relative=path.relative(p.project_path,full);
    if(path.isAbsolute(relative) || relative.startsWith('..'+path.sep) || !fs.lstatSync(full,{throwIfNoEntry:false})?.isFile()) continue;
    fs.chmodSync(full,guard.modes?.[i] ?? 0o666);
  }
  fs.rmSync(file,{force:true});
}
export function protect(p) {
  if(p.read_only!==true) return null;
  const project=path.resolve(p.project_path);
  const file=state(p,'guard');
  const previous=readJSON(file);
  if(previous) {
    if(alive(previous.pid)) throw fault('ENGINE_ERROR','A protected editor or import is already running');
    restore(p,previous);
  }
  const files=[],modes=[];
  for(const entry of fs.readdirSync(project,{recursive:true,withFileTypes:true})) {
    if(!entry.isFile()) continue;
    const full=path.join(entry.parentPath,entry.name);
    const name=path.relative(project,full);
    if(['.godot','addons','.git'].includes(name.split(path.sep,1)[0])) continue;
    const mode=fs.statSync(full).mode & 0o777;
    if(!(mode & 0o200)) continue;
    files.push(name);
    modes.push(mode);
  }
  // Use a private editor profile. Direct opens of protected files fail before
  // writing. A safe-save rename would retry for seconds and leave .tmp files.
  const appdata=path.join(project,'.godot','godot_pipeline_profile');
  for(const version of ['4.6','4.7','4.8'])atomic(path.join(appdata,'Godot','editor_settings-'+version+'.tres'),
    '[gd_resource type="EditorSettings" format=3]\n\n[resource]\nfilesystem/on_save/safe_save_on_backup_then_rename = false\n');
  const guard={id:crypto.randomUUID(),pid:process.pid,files,modes};
  atomic(file,JSON.stringify(guard));
  try {
    for(const [i,name] of files.entries()) fs.chmodSync(path.join(project,name),modes[i] & ~0o222);
  } catch (err) {restore(p,guard); throw err;}
  return {
    env:{...process.env,APPDATA:appdata,...(process.platform==='win32'?{}:{XDG_CONFIG_HOME:appdata,XDG_DATA_HOME:appdata,XDG_CACHE_HOME:appdata}),GODOT_PIPELINE_READ_ONLY:guard.id},
    release:()=>restore(p,guard),
    watch(pid) {
      guard.pid=pid;
      atomic(file,JSON.stringify(guard));
      const watcher=spawn(process.execPath,[fileURLToPath(import.meta.url),project,guard.id],{detached:true,stdio:'ignore',windowsHide:true});
      watcher.unref();
    }
  };
}
if(import.meta.main) {
  const [project_path,id]=process.argv.slice(2);
  if(!project_path || !id) throw new Error('Expected project path and guard ID');
  const p={project_path};
  const guard=readJSON(state(p,'guard'));
  if(guard && guard.id===id) {
    while(alive(guard.pid)) await delay(150);
    restore(p,guard);
  }
}
