import fs from 'node:fs';
import {candidates,digest} from './engines.mjs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export const root = path.resolve(import.meta.dirname, '..');
export const addon = 'addons/godot_pipeline';
export const source = path.join(root, addon);
export const plugin = 'res://' + addon + '/plugin.cfg';
export const engine = '';
export const fault = (errorCode, message, details) => Object.assign(new Error(message), {errorCode, details});
export const invalid = message => { throw fault('INVALID_ARGUMENT', message); };
export function godot(p, gui=false) {
  const fallback=process.platform==='win32'?'godot_console.exe':'godot';
  const raw=p.godot||process.env.GODOT_BIN||(engine&&fs.existsSync(engine)?engine:candidates(engine)[0]?.path)||fallback;
  const exe=path.isAbsolute(raw)||raw.includes('/')||raw.includes('\\')?path.resolve(raw):raw;
  const peer=exe.replace(/_console\.exe$/i,'.exe');
  const selected=gui&&fs.existsSync(peer)?peer:exe;
  const key=gui&&selected!==exe?'GP_GODOT_GUI_SHA256':'GP_GODOT_SHA256';
  if(process.env.GP_GODOT_SHA256&&key==='GP_GODOT_GUI_SHA256'&&!process.env[key])throw fault('ENGINE_MISMATCH','A GUI executable digest is required for a pinned console executable');
  if(process.env[key]&&(!fs.existsSync(selected)||digest(selected)!==process.env[key].toLowerCase()))throw fault('ENGINE_MISMATCH','Godot executable does not match '+key);
  return selected;
}
export function local(p, file) {
  return path.resolve(p.project_path, file.replace(/^res:\/\//,''));
}
export const projectFile = p => local(p, 'project.godot');
export const read = file => fs.readFileSync(file, 'utf8');
export function readJSON(file) {
  try { return JSON.parse(read(file).replace(/^\uFEFF/,'')); } catch { return null; }
}
export function atomic(file, content) {
  fs.mkdirSync(path.dirname(file), {recursive:true});
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(tmp, content, {flag:'wx'});
    fs.renameSync(tmp, file);
  } finally { fs.rmSync(tmp,{force:true}); }
}
export function state(p, name) { return local(p, '.godot/godot_pipeline_' + name + '.json'); }
export function roleKey(p, role) { return role==='runtime' && p?.instance ? 'runtime_' + p.instance : role; }
export function validInstance(name) { return typeof name==='string' && /^[A-Za-z0-9_-]{1,32}$/.test(name) && !/^(?:launch|default)$|_launch$/i.test(name); }
export function alive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid,0); return true; } catch { return false; }
}
export function endpoint(p, role) {
  const key = roleKey(p, role);
  const e = readJSON(state(p, key));
  const start = role==='editor' ? 7850 : 7950;
  const expectedInstance = role==='runtime' ? (p?.instance || '') : '';
  const matchesInstance=process.platform==='win32'?String(e?.instance||'').toLowerCase()===expectedInstance.toLowerCase():(e?.instance||'')===expectedInstance;
  if (!e || e.role !== role || !Number.isInteger(e.port) || e.port<start || e.port>=start+50 ||
      (role==='runtime' && !matchesInstance) ||
      !/^[a-f0-9]{64}$/.test(e.token) || !e.project_path || path.relative(p.project_path,e.project_path) || !alive(e.pid)) return null;
  return e;
}
export function summary(p,role) {
  const key = roleKey(p, role);
  const e = endpoint(p,role);
  return {file:state(p,key),exists:fs.existsSync(state(p,key)),active:!!e,port:e?.port,pid:e?.pid,started_at:e?.started_at,
    ...(role==='runtime' ? {instance:p?.instance || ''} : {})};
}
export function listRuntimeInstances(p) {
  const dir = local(p, '.godot');
  if (!fs.existsSync(dir)) return [];
  const items = [];
  for (const name of fs.readdirSync(dir)) {
    if (name.endsWith('_launch.json')) continue;
    const m = /^godot_pipeline_runtime(?:_([A-Za-z0-9_-]+))?\.json$/.exec(name);
    if (!m) continue;
    const inst = m[1] || '';
    if (inst && !validInstance(inst)) continue;
    const e = endpoint({...p, instance: inst || undefined}, 'runtime');
    if (e) items.push({instance: inst || 'default', instance_id: inst, port: e.port, pid: e.pid, started_at: e.started_at, file: path.join(dir, name)});
  }
  return items.sort((a,b)=>(a.instance_id===''?-1:b.instance_id===''?1:a.instance_id.localeCompare(b.instance_id)));
}
const autoload = 'GodotPipelineRuntime="*res://addons/godot_pipeline/runtime_bridge.gd"';
function section(text,name,transform) {
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const rx = new RegExp('^\\['+name+'\\][ \\t]*(?:\\r?\\n|$)','m');
  const hit = rx.exec(text);
  const start = hit ? hit.index+hit[0].length : text.length;
  const rest = text.slice(start);
  const end = rest.search(/^\[[^\]\r\n]+\]/m);
  const body = end<0 ? rest : rest.slice(0,end);
  const next = transform(body,nl);
  if (body===next) return text;
  if (!next.trim() && hit) return text.slice(0,hit.index).replace(/\r?\n\r?\n$/,nl) + rest.slice(body.length);
  const prefix = hit ? text.slice(0,start) : text + (text.endsWith('\n')?'':nl) + nl + '['+name+']'+nl;
  return prefix+(prefix.endsWith('\n')?'':nl)+next+rest.slice(body.length);
}
export function patch(text, remove, runtime) {
  const item = JSON.stringify(plugin);
  text = section(text,'editor_plugins',(body,nl)=>{
    const rx = /^([ \t]*enabled[ \t]*=[ \t]*PackedStringArray\()([^)]*)(\)[^\r\n]*)(\r?\n|$)/m;
    if (!rx.test(body)) {
      if (/^\s*enabled\s*=/m.test(body)) throw fault('ENGINE_ERROR','Unsupported editor_plugins list, preserving original');
      return remove ? body : body+nl+'enabled=PackedStringArray('+item+')'+nl;
    }
    return body.replace(rx,(all,before,list,after,eol)=>{
      const tokens = list.split(',');
      const found = tokens.findIndex(t=>t.trim()===item);
      if (remove && found>=0) {
        tokens.splice(found,1);
        return tokens.length ? before+tokens.join(',')+after+eol : '';
      }
      if (!remove && found<0) return before+list+(list.trim()?', ':'')+item+after+eol;
      return all;
    });
  });
  if (runtime || remove) text = section(text,'autoload',(body,nl)=>{
    if(remove) return body.replace(/^GodotPipelineRuntime="\*res:\/\/addons\/godot_pipeline\/runtime_bridge\.gd"(?:\r?\n|$)/m,'');
    if (/^GodotPipelineRuntime\s*=/m.test(body) && !body.includes(autoload)) throw fault('ENGINE_ERROR','Autoload name is already used');
    return body.includes(autoload) ? body : body+(body.endsWith('\n')?'':nl)+autoload+nl;
  });
  return text;
}
export function installed(p) {
  const text = fs.existsSync(projectFile(p)) ? read(projectFile(p)) : '';
  return {installed:fs.existsSync(local(p,plugin)),enabled:text.includes(JSON.stringify(plugin)),runtime_autoload:text.includes(autoload)};
}
export function install(p,remove=false) {
  const dir=local(p,addon), file=projectFile(p);
  const old=read(file), next=patch(old,remove,p.with_runtime_autoload);
  const files=fs.readdirSync(source).filter(f=>/\.(gd|cfg|tscn)$/.test(f));
  if(!remove) {
    fs.mkdirSync(dir,{recursive:true});
    for(const f of files) {
      const bytes=fs.readFileSync(path.join(source,f)), dest=path.join(dir,f);
      if(!fs.existsSync(dest) || !fs.readFileSync(dest).equals(bytes)) atomic(dest,bytes);
    }
  }
  if(old!==next) atomic(file,next);
  if(remove && fs.existsSync(dir)) {
    for(const f of files) {
      const dest=path.join(dir,f);
      if(fs.existsSync(dest) && fs.readFileSync(dest).equals(fs.readFileSync(path.join(source,f)))) {
        fs.unlinkSync(dest);
        fs.rmSync(dest+'.uid',{force:true});
      }
    }
    if(!fs.readdirSync(dir).length) fs.rmdirSync(dir);
  }
  return {...installed(p),directory:dir,project_changed:old!==next};
}
