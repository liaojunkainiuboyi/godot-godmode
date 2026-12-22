import {profile} from './profile.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {invalid,fault} from '../config.mjs';
import {nint,str,under,unique,hash} from './util.mjs';
import {validate} from './world.mjs';
export function destination(ctx) {
 const {o,p}=ctx;
 const folder=o.dir??(p.report_path?path.dirname(p.report_path):undefined);
 if(!folder||!path.isAbsolute(str(folder)))invalid('Capture needs an absolute dir or report_path outside the game');
 const game=fs.realpathSync(p.project_path);
 let parent=path.resolve(folder);
 while(!fs.existsSync(parent)&&parent!==path.dirname(parent))parent=path.dirname(parent);
 const boundary=fs.realpathSync(parent);
 if(!fs.statSync(boundary).isDirectory()||!path.relative(game,boundary)||under(game,boundary))invalid('Choose a folder outside the project');
 const dir=path.resolve(boundary,path.relative(parent,folder));
 if(!path.relative(game,dir)||under(game,dir))invalid('Choose a folder outside the project');
 return dir;
}
function savePair(pair,folder){
 if(!pair?.restored||pair.mode!=='DEBUG_DRAW_OVERDRAW')throw fault('CAPTURE_FAILED','Update the project plugin and restart the game to enable overdraw');
 const bytes=['reference_png','diagnostic_png'].map(key=>{
  const png=Buffer.from(pair[key]??'','base64');
  delete pair[key];
  if(png.length<33||png.length>12*1024*1024||png.readBigUInt64BE(0)!==0x89504e470d0a1a0an||
     png.readUInt32BE(16)!==pair.width||png.readUInt32BE(20)!==pair.height)throw fault('CAPTURE_FAILED','Invalid PNG reply');
  return png;
 });
 if(bytes[0].equals(bytes[1]))throw fault('CAPTURE_FAILED','No distinct diagnostic');
 const dir=unique(folder,'overdraw');
 for(const [i,key] of ['reference','diagnostic'].entries()){
  const file=path.join(dir,key+'.png');
  fs.writeFileSync(file,bytes[i],{flag:'wx',mode:0o600});
  pair[key]={file,sha256:hash(bytes[i]),bytes:bytes[i].length};
 }
}
export async function run(ctx){
 const {op,live,o}=ctx;
 if(op==='functions')return profile(ctx);
 if(op==='asset_views')return (await import('./asset-views.mjs')).run(ctx);
 if(op==='memory')return (await import('./memory.mjs')).run(ctx);
 if(op==='audio'||op==='movie'||op==='waveform')return (await import('./audio.mjs')).run(ctx);
 if(op==='clip')return (await import('./clip.mjs')).clip(ctx);
 if(op==='materials'){validate(op,o);return live('runtime','review.materials',o)}
 if(op==='render'){
  nint(o.frames??60,1,2400);nint(o.settle??8,1,360);
  if(o.hide_paths!==undefined&&(!Array.isArray(o.hide_paths)||o.hide_paths.length>128))invalid('Specify up to 128 paths');
  o.hide_paths?.forEach(k=>str(k));
  if(o.overdraw!==undefined&&typeof o.overdraw!=='boolean')invalid('Expected boolean overdraw');
  if(o.max_resolution!==undefined)nint(o.max_resolution,128,1600);
  const folder=o.overdraw?destination(ctx):undefined;
  const v=await live('runtime','review.render',o);
  if(o.overdraw)savePair(v.overdraw,folder);
  const {base,hidden,...info}=v;
  const delta=hidden?Object.fromEntries(Object.keys(base.summary).map(k=>[k,base.summary[k]&&hidden.summary[k]?base.summary[k].median-hidden.summary[k].median:null])):undefined;
  return {...info,base:base.summary,hidden:hidden?.summary,median_reduction:delta,full_report:{...v,median_reduction:delta}};
 }
 if(op==='shader')return (await import('./shader.mjs')).compile(ctx);
 if(op==='views'||op==='compare')return (await import('./views.mjs')).views(ctx);
 invalid('Unknown review op');
}
