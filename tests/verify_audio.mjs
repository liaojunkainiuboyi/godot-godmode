import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {Client,fixture,report,removeFixture,stopOwned,out} from './testkit.mjs';
import {install} from '../lib/config.mjs';
import {wave} from '../lib/studio/audio.mjs';
const project=fixture(`extends Node
var frames:=0
func _ready():
	AudioServer.add_bus()
	var index:=AudioServer.bus_count-1
	AudioServer.set_bus_name(index,"Ward")
	AudioServer.set_bus_send(index,"Master")
	AudioServer.add_bus_effect(index,AudioEffectLowPassFilter.new())
	var tone:=AudioStreamWAV.new()
	tone.format=AudioStreamWAV.FORMAT_16_BITS
	tone.mix_rate=44100
	var sound:=PackedByteArray()
	sound.resize(44100*2)
	for i in 44100:
		sound.encode_s16(2*i,int(sin(2*PI*440.0*i/44100.0)*7000))
	tone.data=sound
	tone.loop_mode=AudioStreamWAV.LOOP_FORWARD
	tone.loop_end=44100
	$Signal.stream=tone
	$Signal.bus="Ward"
	$Signal.play()
func _process(_dt):
	frames+=1
	$Bar.position.x=30+6*frames
	$Sample.text="AUDIO    /    " + str(frames).pad_zeros(3)
`,`
[node name="Signal" type="AudioStreamPlayer" parent="."]
[node name="NoStream2D" type="AudioStreamPlayer2D" parent="."]
[node name="NoStream3D" type="AudioStreamPlayer3D" parent="."]
[node name="Slate" type="ColorRect" parent="."]
offset_right = 640.0
offset_bottom = 360.0
color = Color(0.025,0.066,0.12,1)
[node name="Bar" type="ColorRect" parent="."]
offset_left = 30.0
offset_right = 106.0
offset_top = 42.0
offset_bottom = 88.0
color = Color(0.20,0.91,0.73,1)
[node name="Sample" type="Label" parent="."]
offset_left = 30.0
offset_top = 108.0
offset_right = 280.0
offset_bottom = 144.0
text = "AUDIO"
`);
const r={ok:false,checks:[]},id='audio',owned=new Map(),c=new Client(project);
const check=(name,b)=>{assert(b,name);r.checks.push(name)};
const review=(op,options,code)=>c.call('review',{op,options,...(op==='audio'?{instance:id}:{}),timeout:60000},code);
const run=(tool,args={})=>c.runtime(id,tool,{...args,timeout:15000});
try{
 install({project_path:project});r.server=(await c.init()).serverInfo;r.version=(await c.call('doctor')).version;
 fs.mkdirSync(out,{recursive:true});
 const bad=path.join(out,'invalid-wave.wav');
 fs.writeFileSync(bad,Buffer.alloc(48));
 await review('waveform',{file:bad},'INVALID_AUDIO');
 await review('movie',{dir:project},'INVALID_ARGUMENT');
 await review('movie',{dir:out,frames:1200,size:[3840,2160]},'INVALID_ARGUMENT');
 await review('movie',{dir:out,scene:'res://../fake.tscn'},'INVALID_ARGUMENT');
 check('malformed WAV and unsafe or oversized captures rejected',true);
 const s=await run('launch',{headless:true,wait:true,max_fps:80});assert(!s.reused);owned.set(id,s.pid);
 const audio=await review('audio',{sample_ms:200});r.live=audio;
 const bus=audio.buses.find(v=>v.name==='Ward'),source=audio.players.find(v=>v.path==='Signal');
 check('real bus, effect, send and channel sampling',audio.samples>1&&bus.send==='Master'&&bus.effects[0].type==='AudioEffectLowPassFilter');
 check('live audio state, 2D/3D empty player warnings',audio.playing===1&&source.route.buses.join()==='Ward,Master'&&audio.warnings.filter(v=>v.flags.includes('NO_STREAM')).length===2);
 await run('eval',{code:'AudioServer.set_bus_mute(AudioServer.get_bus_index("Ward"),true)\nreturn true'});
 const muted=await review('audio',{include_stopped:false});
 check('muted route and active-player filter',muted.total===1&&muted.players[0].flags.includes('MUTED_ROUTE'));
 await review('movie',{dir:out},'BUSY');
 check('movie refuses an active project',true);
 const stopped=await run('stop');assert(stopped.stopped&&!stopped.forced);owned.delete(id);
 if(process.env.GP_AUDIO_LIVE_ONLY!=='1'){
  const clip=await review('movie',{dir:out,scene:'res://main.tscn',frames:24,fps:24,size:[320,180],encode:!!process.env.GP_FFMPEG});
  r.movie=clip;
  check('24 numbered and visibly changing PNG frames',clip.frames===24&&clip.distinct_frames>20&&clip.width===320&&clip.height===180);
  check('synchronous WAV contains test tone without overload',!clip.audio.silent&&clip.audio.peak>.04&&clip.audio.peak<.9&&clip.audio.full_scale_samples===0&&Math.abs(clip.drift_ms)<42);
  const data=await review('waveform',{file:clip.audio.file,windows:12});
  check('independent waveform readback',data.envelope.length===12&&data.sha256===clip.audio.sha256&&data.envelope.filter(x=>x.peak_dbfs!==null).length>8);
  if(process.env.GP_FFMPEG)check('MP4 video and audio decoded to completion',clip.video.decoded&&clip.video.bytes>1000);
  const damaged=fs.readFileSync(clip.audio.file);
  fs.writeFileSync(bad,damaged.subarray(0,damaged.length-2));
  assert.throws(()=>wave(bad),e=>e.errorCode==='INVALID_AUDIO');
  check('truncated audio fails',true);
 }
 r.ok=true;
}catch(e){r.error=e.stack;r.details=e.details;r.project=project;process.exitCode=1}
finally{await stopOwned(project,owned);await c.close();report('audio',r);if(r.ok)removeFixture(project);console.log(JSON.stringify({...r,live:undefined,movie:r.movie?.video}))}
