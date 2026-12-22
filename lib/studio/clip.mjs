import fs from 'node:fs';
import path from 'node:path';
import {invalid,fault} from '../config.mjs';
import {nint,bounded,unique,under,sha,receipt} from './util.mjs';
import {validateTape} from '../playtest.mjs';

// Godot emits lossy WebP as independent VP8 key frames. Mux the encoded
// packets without changing any pixels or requiring an external media service.
const concat=pieces=>Buffer.concat(pieces);
function uint(n){
 if(!Number.isSafeInteger(n)||n<0)throw Error('Invalid EBML integer');
 const bytes=Buffer.alloc(8);bytes.writeBigUInt64BE(BigInt(n));
 let i=0;while(i<7&&bytes[i]===0)i++;return bytes.subarray(i);
}
function size(n){
 for(let i=1;i<=6;i++)if(n<2**(i*7)-1){
  const v=Buffer.alloc(i);v.writeUIntBE(n,0,i);v[0]|=1<<(8-i);return v;
 }
 throw Error('EBML element too large');
}
function tag(id,payload){
 const body=typeof payload==='number'?uint(payload):typeof payload==='string'?Buffer.from(payload):Array.isArray(payload)?concat(payload):payload;
 return concat([Buffer.from(id,'hex'),size(body.length),body]);
}
function vp8(frame,w,h){
 const id=n=>frame.toString('ascii',n,n+4);
 if(id(0)!=='RIFF'||id(8)!=='WEBP'||frame.readUInt32LE(4)+8!==frame.length)throw fault('CAPTURE_FAILED','Bad WebP envelope');
 for(let start=12;start+8<=frame.length;){
  const count=frame.readUInt32LE(start+4),offset=start+8;
  if(offset+count>frame.length)break;
  if(id(start)==='VP8 '){
   const data=frame.subarray(offset,offset+count);
   if(data.length<10||data[0]&1||data.readUIntBE(3,3)!==0x9d012a||(data.readUInt16LE(6)&0x3fff)!==w||(data.readUInt16LE(8)&0x3fff)!==h)break;
   return data;
  }
  start=offset+count+(count&1);
 }
 throw fault('CAPTURE_FAILED','Expected VP8 intra-coded WebP packet at the requested resolution');
}
export function mux(dir,data,fps){
 const {width,height,hz,samples}=data;
 const header=tag('1a45dfa3',[tag('4286',1),tag('42f7',1),tag('42f2',4),tag('42f3',8),tag('4282','webm'),tag('4287',2),tag('4285',2)]);
 const duration=Buffer.alloc(8);
 duration.writeDoubleBE(data.ticks*1000/hz+1000/fps);
 const info=tag('1549a966',[tag('2ad7b1',1000000),tag('4d80','Godot Pipeline'),tag('5741','Godot Pipeline'),tag('4489',duration)]);
 const tracks=tag('1654ae6b',[tag('ae',[tag('d7',1),tag('73c5',1),tag('83',1),tag('9c',0),tag('86','V_VP8'),tag('23e383',Math.round(1e9/fps)),tag('e0',[tag('b0',width),tag('ba',height)])])]);
 const clusters=[],cues=[];
 let cursor=info.length+tracks.length,prev=-1,clusterStart=0,blocks=[];
 function flush(){
  if(!blocks.length)return;
  const block=tag('1f43b675',[tag('e7',clusterStart),...blocks]);
  cues.push(tag('bb',[tag('b3',clusterStart),tag('b7',[tag('f7',1),tag('f1',cursor)])]));
  clusters.push(block);cursor+=block.length;blocks=[];
 }
 for(let i=0;i<samples.length;i++){
  const row=samples[i];
  if(row.file!=='frame_'+String(i).padStart(5,'0')+'.webp'||!Number.isSafeInteger(row.tick)||row.tick<=prev||row.tick>data.ticks)invalid('Non-monotonic or unsafe capture');
  const packet=fs.readFileSync(path.join(dir,row.file));
  if(packet.length!==row.bytes)throw fault('CAPTURE_FAILED','Incomplete frame');
  const ts=Math.round(row.tick*1000/hz);
  if(ts-clusterStart>=2000){flush();clusterStart=ts}
  const block=Buffer.from([0x81,0,0,0x80]);
  block.writeInt16BE(ts-clusterStart,1);blocks.push(tag('a3',[block,vp8(packet,width,height)]));
  row.time_ms=ts;prev=row.tick;
 }
 flush();
 const tail=tag('1c53bb6b',cues);
 const fd=fs.openSync(path.join(dir,'clip.webm'),'wx');
 try{for(const buf of [header,Buffer.from('18538067','hex'),size(cursor+tail.length),info,tracks,...clusters,tail])fs.writeFileSync(fd,buf)}
 finally{fs.closeSync(fd)}
}
export async function clip({p,o,live}){
 const fps=nint(o.fps??15,1,60),max_resolution=nint(o.max_resolution??960,64,1920);
 const quality=bounded(o.quality??.83,.1,1);
 if(o.tape!==undefined)validateTape(o.tape);
 if(o.lockstep!==undefined&&typeof o.lockstep!=='boolean')invalid('Use boolean lockstep');
 if(o.tape&&o.ticks!==undefined)invalid('Supply either a v1 tape or a tick count');
 const ticks=nint(o.tape?.ticks??o.ticks??180,1,3600);
 if(o.tape&&ticks*fps/o.tape.hz>1800)invalid('Shorten the capture or reduce fps to stay within 1800 frames');
 const {destination}=await import('./review.mjs');
 const output=destination({p,o});
 if(under(p.project_path,output)||path.resolve(p.project_path)===output)invalid('Use an output directory outside the game');
 const dir=unique(output,'clip');
 const data=await live('runtime','review.clip',{dir,fps,ticks,max_resolution,quality,lockstep:o.lockstep??true,...(o.tape?{tape:o.tape}:{})});
 if(!data.step_limit_restored||!data.pause_restored||data.ticks!==ticks||!Array.isArray(data.samples)||data.samples.length<2)throw fault('CAPTURE_FAILED','Missing frame or paused state was not restored',{dir});
 mux(dir,data,fps);
 const file=path.join(dir,'clip.webm');
 const result={file,dir,sha256:sha(file),width:data.width,height:data.height,frames:data.samples.length,target_fps:fps,effective_fps:Math.round((data.samples.length-1)*data.hz*100/ticks)/100,lockstep:data.lockstep,ticks,hz:data.hz,seconds:data.ticks/data.hz,codec:'VP8',audio:false,events_played:data.replay.events_played,paused_restored:data.pause_restored};
 const full_report={...result,...data,tape:o.tape};
 result.report=receipt(path.join(dir,'clip.json'),full_report);
 return {...result,full_report};
}
