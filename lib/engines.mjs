// Discovery never launches a candidate. Explicit paths and GODOT_BIN take
// precedence, even if missing, to avoid silently selecting a different engine.
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import {createHash} from 'node:crypto';

const win=process.platform==='win32',mac=process.platform==='darwin';
const executable=file=>{
 try{fs.accessSync(file,fs.constants.X_OK);return fs.statSync(file).isFile()}catch{return false}
};
export function candidates(pin,options={}){
 const rows=[],seen=new Set();
 const add=(file,source)=>{
  if(!file||!path.isAbsolute(file)||!executable(file))return;
  const key=fs.realpathSync(file);
  if(seen.has(key))return;seen.add(key);
  rows.push({path:file,resolved:key,source,bytes:fs.statSync(key).size,console:/_console\.exe$/i.test(file),mono:/mono/i.test(file)});
 };
 add(pin,'configured');
 const home=os.homedir();
 const names=win?['godot_console.exe','godot.exe','godot4.exe']:['godot4','godot'];
 const paths=(process.env.PATH??'').split(path.delimiter).filter(d=>path.isAbsolute(d));
 for(const d of paths)for(const exe of names)add(path.join(d,exe),'PATH');
 const known=win?[process.env.ProgramFiles,process.env['ProgramFiles(x86)'],process.env.LOCALAPPDATA&&path.join(process.env.LOCALAPPDATA,'Programs')].filter(Boolean).map(d=>path.join(d,'Godot')):mac?['/Applications/Godot.app/Contents/MacOS',path.join(home,'Applications/Godot.app/Contents/MacOS')]:['/usr/local/bin','/usr/bin','/opt/godot',path.join(home,'.local/bin')];
 const steam=win?[process.env['ProgramFiles(x86)'],process.env.ProgramFiles].filter(Boolean).map(d=>path.join(d,'Steam')):mac?[path.join(home,'Library/Application Support/Steam')]:[path.join(home,'.local/share/Steam'),path.join(home,'.steam/steam')];
 const roots=[...known,...steam.map(d=>path.join(d,'steamapps/common/Godot Engine')), ...(options.folders??[])];
 for(const dir of roots){
  if(!path.isAbsolute(dir))continue;
  let files;try{files=fs.readdirSync(dir).sort().reverse()}catch{continue}
  for(const n of files)if(/^(?:godot4?|godot_v4\.[\w.-]+)(?:_console)?(?:\.exe)?$/i.test(n))add(path.join(dir,n),steam.some(s=>dir.startsWith(s))?'Steam':'install');
  if(mac)add(path.join(dir,'Godot.app/Contents/MacOS/Godot'),'macOS');
 }
 return rows;
}
const known=new Map();
export function digest(file){
 const stat=fs.statSync(file,{bigint:true});
 const key=[file,stat.size,stat.ctimeNs,stat.mtimeNs,stat.ino].join('/');
 if(known.has(key))return known.get(key);
 const h=createHash('sha256'),fd=fs.openSync(file,'r'),b=Buffer.alloc(1024*1024);
 try{for(;;){const n=fs.readSync(fd,b);if(!n)break;h.update(b.subarray(0,n))}}finally{fs.closeSync(fd)}
 const hex=h.digest('hex');
 known.set(key,hex);
 return hex;
}
