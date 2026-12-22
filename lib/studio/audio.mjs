import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {invalid,fault,godot} from '../config.mjs';
import {nint,str,unique,receipt,hash,sha,exec,ensureIdle,exists,projectPath,cloneProject,under} from './util.mjs';
import {checkCancelled} from '../requests.mjs';
import {destination} from './review.mjs';

function only(o,spec){
 if(Object.keys(o).some(key=>!spec.split(' ').includes(key)))invalid('Expected '+spec);
 for(const k of ['include_stopped','encode'])if(k in o&&typeof o[k]!=='boolean')invalid(k+' must be boolean');
}
const db=v=>v>0?Math.round(2000*Math.log10(v))/100:null;
const bad=msg=>{throw fault('INVALID_AUDIO',msg)};
export function wave(file,windows=64){
 if(!path.isAbsolute(str(file))||!file.toLowerCase().endsWith('.wav')||!fs.lstatSync(file,{throwIfNoEntry:false})?.isFile())invalid('Choose a regular absolute WAV file');
 nint(windows,1,512);
 const size=fs.statSync(file).size;
 if(size<44||size>128*1024*1024)bad('WAV size must be 44 B to 128 MiB');
 const b=fs.readFileSync(file),four=off=>b.toString('ascii',off,off+4);
 if(four(0)!=='RIFF'||four(8)!=='WAVE'||b.readUInt32LE(4)+8!==b.length)bad('Incomplete or unsupported RIFF WAV file');
 let format,rate=0,channels=0,stride=0,bits=0,offset=0,length=0;
 for(let i=12;i+8<=b.length;){
  const tag=four(i),n=b.readUInt32LE(i+4),body=i+8;
  if(body+n>b.length)bad('Truncated '+tag+' chunk');
  if(tag==='fmt '){
   if(n<16||rate)bad('Missing or duplicate format');
   format=b.readUInt16LE(body);channels=b.readUInt16LE(body+2);
   rate=b.readUInt32LE(body+4);stride=b.readUInt16LE(body+12);bits=b.readUInt16LE(body+14);
   if(format===65534&&n>=40&&b.subarray(body+28,body+40).toString('hex')==='00001000800000aa00389b71')format=b.readUInt32LE(body+24);
   if(channels<1||channels>8||rate<1000||rate>384000||stride!==channels*bits/8||b.readUInt32LE(body+8)!==rate*stride||
    !(format===1&&[8,16,24,32].includes(bits)||format===3&&bits===32))bad('Expected interleaved 8/16/24/32-bit PCM or 32-bit float audio');
  }
  if(tag==='data'){
   if(offset)bad('Multiple data chunks');
   offset=body;length=n;
  }
  i=body+n+(n%2);
 }
 if(!offset||!length||!stride||length%stride)bad('Missing or misaligned sample data');
 const frames=length/stride,width=bits/8,count=Math.min(windows,frames);
 const peaks=Array(channels).fill(0),energy=Array(channels).fill(0),clips=Array(channels).fill(0);
 const envelope=Array.from({length:count},()=>({peak:0,rms:0,frames:0}));
 const scale=2**(bits-1);
 for(let i=0,pos=offset;i<frames;i++){
  const bucket=envelope[Math.floor(i*count/frames)];
  bucket.frames++;
  for(let c=0;c<channels;c++,pos+=width){
   const v=format===3?b.readFloatLE(pos):bits===8?(b[pos]-128)/128:b.readIntLE(pos,width)/scale;
   if(!Number.isFinite(v))bad('Non-finite sample');
   const a=Math.abs(v);peaks[c]=Math.max(peaks[c],a);energy[c]+=v*v;
   if(v<=-1||v>=(format===3?1:1-1/scale))clips[c]++;
   bucket.peak=Math.max(bucket.peak,a);bucket.rms+=v*v;
  }
 }
 const peak=Math.max(...peaks);
 return {file,sha256:hash(b),encoding:format===3?'float':'pcm',rate,channels,bits,frames,seconds:frames/rate,peak,peak_dbfs:db(peak),
  rms_dbfs:db(Math.sqrt(energy.reduce((a,b)=>a+b,0)/(channels*frames))),silent:peak===0,full_scale_samples:clips.reduce((a,b)=>a+b,0),
  per_channel:peaks.map((v,i)=>({peak:v,peak_dbfs:db(v),rms_dbfs:db(Math.sqrt(energy[i]/frames)),full_scale_samples:clips[i]})),
  envelope:envelope.map(({peak,rms,frames})=>({peak_dbfs:db(peak),rms_dbfs:db(Math.sqrt(rms/(channels*frames))),frames}))};
}
const movieError=(msg,dir,detail)=>{throw fault('CAPTURE_FAILED',msg,{dir,detail})};
async function movie(ctx){
 const {o,p}=ctx;
 only(o,'dir frames fps size scene encode');
 if(p.instance!==undefined)invalid('Movie Maker starts a separate process. Omit instance.');
 const frames=nint(o.frames??90,1,3600),fps=nint(o.fps??30,1,240);
 const size=o.size??[960,540];
 if(!Array.isArray(size)||size.length!==2||size.some(s=>!Number.isInteger(s)||s<64||s>4096||s%2))invalid('Use two even dimensions in 64..4096');
 const [width,height]=size;
 const bytes=width*height*4*frames;
 if(bytes>2*1024**3||frames/fps>90)invalid('Maximum 90 seconds and 2 GiB of raw image data');
 const args=[];
 if(o.scene!==undefined){
  if(!str(o.scene).startsWith('res://')||!/\.(tscn|scn)$/i.test(o.scene)||!exists(projectPath(p,o.scene)))invalid('Expected an existing project scene');
  args.push(o.scene);
 }
 const ffmpeg=process.env.GP_FFMPEG;
 if(o.encode&&(!ffmpeg||!path.isAbsolute(ffmpeg)||!exists(ffmpeg)))throw fault('NOT_CONFIGURED','Set GP_FFMPEG to a trusted absolute executable, or omit encode for PNG and WAV.');
 ensureIdle(p);
 const dir=unique(destination(ctx),'movie'),base=path.join(dir,'frame');
 const disk=fs.statfsSync(dir);
 if(disk.bavail*disk.bsize<bytes*1.5+128*1024**2)throw fault('INSUFFICIENT_SPACE','Choose a folder with more free space');
 const started=new Date().toISOString();
 // Movie Maker may read its output size before honoring --resolution.
 // Use a throwaway project copy, preserving the user's own overrides and launch settings.
 const cache=path.resolve(process.env.GP_RUNTIME_CACHE||os.tmpdir());
 const root=fs.realpathSync(p.project_path);
 if(!path.relative(root,cache)||under(root,cache))invalid('Set GP_RUNTIME_CACHE outside the project');
 fs.mkdirSync(cache,{recursive:true});
 const parent=fs.realpathSync(cache);
 if(!path.relative(root,parent)||under(root,parent))invalid('Cache must be outside the project');
 const stage=unique(parent,'gp-movie'),copy=path.join(stage,'game');
 let proc;
 try{
  const q=cloneProject(p,copy,true);
  const override=projectPath(q,'override.cfg');
  fs.appendFileSync(override,'\n[display]\nwindow/size/viewport_width='+width+'\nwindow/size/viewport_height='+height+
   '\nwindow/size/window_width_override=0\nwindow/size/window_height_override=0\nwindow/size/mode=0\n');
  proc=await exec(godot(p),['--path',copy,'--windowed','--resolution',width+'x'+height,'--disable-vsync',
   '--write-movie',base+'.png','--fixed-fps',String(fps),'--quit-after',String(frames),...args],{cwd:copy,timeout:p.timeout});
 }finally{
  if(path.dirname(stage)===parent&&path.basename(stage).startsWith('gp-movie-')&&fs.realpathSync(stage)===stage)fs.rmSync(stage,{recursive:true,force:true,maxRetries:3});
 }
 if(proc.exit!==0||/SCRIPT ERROR:|Parse Error:|^ERROR:/m.test(proc.log))movieError('Movie Maker did not exit cleanly',dir,proc.log.slice(-1800));
 const images=fs.readdirSync(dir).filter(s=>/^frame\d{8}\.png$/.test(s)).sort();
 if(images.length!==frames)movieError('Wrong number of PNG frames',dir,{requested:frames,found:images.length,log:proc.log.slice(-1000)});
 const rows=[],distinct=new Set();let image_bytes=0;
 for(const [i,file] of images.entries()){
  checkCancelled();
  const buf=fs.readFileSync(path.join(dir,file));
  if(file!=='frame'+String(i).padStart(8,'0')+'.png'||buf.length<46||buf.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||buf.readUInt32BE(16)!==width||buf.readUInt32BE(20)!==height||buf.subarray(-8,-4).toString()!=='IEND')
   movieError('Incorrect PNG order, dimensions or incomplete frame',dir,file);
  const sha256=hash(buf);distinct.add(sha256);image_bytes+=buf.length;rows.push({i,file,seconds:i/fps,bytes:buf.length,sha256});
 }
 const {envelope,...audio}=wave(base+'.wav',Math.min(frames,512));
 const drift_ms=1000*(audio.seconds-frames/fps);
 if(Math.abs(drift_ms)>1000/fps+1)movieError('WAV duration differs by more than one video frame',dir,{drift_ms,audio});
 const result={dir,started,scene:o.scene??null,frames,distinct_frames:distinct.size,width,height,fps,seconds:frames/fps,image_bytes,
  first:path.join(dir,images[0]),last:path.join(dir,images.at(-1)),audio,drift_ms,encoder:'Godot Movie Maker',video:null};
 if(o.encode){
  const mp4=path.join(dir,'movie.mp4');
  const run=await exec(ffmpeg,['-nostdin','-v','error','-n','-framerate',String(fps),'-i','frame%08d.png','-i','frame.wav',
   '-map','0:v:0','-map','1:a:0','-c:v','libx264','-crf','17','-pix_fmt','yuv420p','-c:a','aac','-b:a','192k','-movflags','+faststart','movie.mp4'],{cwd:dir,timeout:p.timeout});
  if(run.exit!==0||!exists(mp4)||fs.statSync(mp4).size<512)movieError('MP4 encoding failed. PNG/WAV sources retained.',dir,run.log.slice(-1000));
  const verified=await exec(ffmpeg,['-nostdin','-v','error','-xerror','-i','movie.mp4','-map','0:v:0','-map','0:a:0','-f','null','-'],{cwd:dir,timeout:p.timeout});
  if(verified.exit!==0)movieError('Encoded movie failed video or audio decoding',dir,verified.log.slice(-1000));
  result.video={file:mp4,bytes:fs.statSync(mp4).size,sha256:sha(mp4),decoded:true,video:'H.264',audio:'AAC'};
 }
 const full={...result,sequence:rows,audio:{...audio,envelope}};
 result.manifest=receipt(path.join(dir,'movie.json'),full);
 return {...result,full_report:full};
}
export async function run(ctx){
 const {o,op,live}=ctx;
 if(op==='movie')return movie(ctx);
 if(op==='waveform'){only(o,'file windows');return wave(o.file,o.windows)}
 only(o,'limit sample_ms include_stopped');
 if(o.limit!==undefined)nint(o.limit,1,512);
 if(o.sample_ms!==undefined)nint(o.sample_ms,0,5000);
 return live('runtime','review.audio',o);
}
