import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {install} from '../lib/config.mjs';
import {Client,fixture,report,removeFixture,stopOwned} from './testkit.mjs';
const project=fixture(`extends Node
var log:=[]
var ticks:=0
var emit_pending:=false
func _physics_process(_delta):
	ticks+=1
	if emit_pending:
		emit_pending=false
		real_local_input()
func _input(e:InputEvent):
	if e is InputEventScreenTouch:
		log.append(["t",e.index,e.pressed,e.position.x,e.position.y,e.double_tap,e.canceled])
	if e is InputEventScreenDrag:
		log.append(["d",e.index,e.position.x,e.position.y,e.relative.x,e.relative.y,e.pressure])
	if e is InputEventMouseMotion:
		log.append(["m",e.position.x,e.position.y,e.relative.x,e.relative.y,e.screen_relative.x])
	if e is InputEventJoypadButton:
		log.append(["b",e.device,e.button_index,e.pressed])
	if e is InputEventJoypadMotion:
		log.append(["j",e.device,e.axis,e.axis_value])
	if e is InputEventKey:
		log.append(["k",e.keycode,e.pressed,e.shift_pressed])
func real_local_input():
	var event=InputEventScreenTouch.new()
	event.index=2
	event.position=Vector2(500,250)
	event.pressed=true
	get_viewport().push_input(event,true)
	event=event.duplicate()
	event.pressed=false
	get_viewport().push_input(event,true)
`);
const config=path.join(project,'project.godot');
fs.writeFileSync(config,fs.readFileSync(config,'utf8').replace('width=420','width=1920').replace('height=260','height=1080\nwindow/stretch/mode="canvas_items"'));
const owned=new Map(),c=new Client(project),r={ok:false,checks:[]},id='mobile';
const call=(key,args,code)=>c.runtime(id,key,{...args,timeout:15000},code);
const play=(tape,code)=>call('input',{op:'replay',tape},code);
const log=async()=>(await call('eval',{code:'var rows=scene.log.duplicate(true)\nscene.log.clear()\nreturn rows'})).value;
const check=(label,b)=>{assert(b,label);r.checks.push(label)};
const near=(x,y)=>Math.abs(x-y)<.002;
const motion={kind:'motion',tick:0,x:960,y:540,dx:42,dy:-9,screen_dx:17,screen_dy:-4};
const tape={format:1,coordinates:'viewport',hz:60,ticks:8,events:[motion,
 {kind:'touch',finger:0,pressed:true,x:100,y:200,tick:1,double_tap:true},
 {kind:'touch',finger:1,pressed:true,x:500,y:240,tick:1},
 {kind:'drag',finger:0,x:140,y:190,dx:40,dy:-10,tick:2,pressure:.75},
 {kind:'touch',finger:1,pressed:false,x:500,y:240,tick:3,canceled:true},
 {kind:'joy_button',device:2,button:4,pressed:true,tick:4},
 {kind:'joy_axis',device:2,axis:1,value:-.5,tick:5},
 {kind:'key',keycode:65,pressed:true,shift:true,tick:6}
]};
try{
 install({project_path:project});r.server=(await c.init()).serverInfo;r.version=(await c.call('doctor')).version;
 for(const bad of [{fixed_fps:0},{fixed_fps:1200},{fixed_fps:60,max_fps:30}])await call('launch',bad,'INVALID_ARGUMENT');
 const s=await call('launch',{wait:true,headless:true,start_paused:true,fixed_fps:60});assert(!s.reused);owned.set(id,s.pid);
 check('fixed step with invalid clock settings rejected',s.fixed_fps===60&&s.paused);
 await play({...tape,coordinates:'relative'},'INVALID_ARGUMENT');
 await play({...tape,events:[{...tape.events[1],finger:-1}]},'INVALID_ARGUMENT');
 await play({...tape,events:[{...tape.events[3],pressure:3}]},'INVALID_ARGUMENT');
 check('invalid input spaces, fingers and pressure rejected',true);
 const q=await play(tape);
 check('releases held finger, key, gamepad button and axis',q.released===4&&q.events_played===8);
 const rows=await log();r.received=rows;
 const [m]=rows.filter(v=>v[0]==='m'),touches=rows.filter(v=>v[0]==='t'),drag=rows.find(v=>v[0]==='d');
 check('viewport motion unaffected by 64x64 headless window',m&&near(m[1],960)&&near(m[2],540)&&near(m[3],42)&&near(m[4],-9)&&near(m[5],17));
 check('two simultaneous fingers and canceled contact',touches.length===4&&touches[0][5]&&touches[1][1]===1&&touches[2][6]&&!touches[2][2]);
 check('pressure and relative movement restored',drag&&near(drag[2],140)&&near(drag[3],190)&&near(drag[4],40)&&near(drag[5],-10)&&near(drag[6],.75));
 check('automatic release occurs at the last drag position',!touches[3][2]&&near(touches[3][3],140)&&near(touches[3][4],190));
 check('gamepad and modified key neutralized',rows.some(v=>v[0]==='j'&&v[3]===0)&&rows.some(v=>v[0]==='b'&&!v[3])&&rows.some(v=>v[0]==='k'&&v[2]&&v[3])&&rows.some(v=>v[0]==='k'&&!v[2]));
 const old={format:1,hz:60,ticks:2,events:[motion]};
 await play(old);const legacy=await log();await play({...old,coordinates:'window'});const window=await log();
 check('legacy tape preserves original window semantics',JSON.stringify(legacy)===JSON.stringify(window)&&!near(window[0][3],42));
 await call('input',{op:'record_start'});
 await call('eval',{code:'scene.emit_pending=true\nreturn true'});
 await call('time',{op:'step',kind:'physics',frames:6});
 const res=await call('input',{op:'record_stop'});r.recorded=res.tape;
 const recorded=await log();await play(res.tape);const replayed=await log();r.playback={recorded,replayed};
 check('new recording is viewport-relative and includes live touch',res.tape.coordinates==='viewport'&&res.tape.events.length===2&&res.tape.events[0].finger===2);
 check('touch replay preserves game-visible positions',recorded.length===2&&replayed.length===2&&near(replayed[0][3],500)&&near(replayed[0][4],250));
 r.ok=true;
}catch(e){r.error=e.stack;r.details=e.details;r.project=project;process.exitCode=1}
finally{await stopOwned(project,owned);await c.close();report('input_spaces',r);if(r.ok)removeFixture(project);console.log(JSON.stringify(r))}
