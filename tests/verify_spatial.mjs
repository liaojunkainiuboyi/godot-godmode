import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {Client,fixture,report,removeFixture,stopOwned} from './testkit.mjs';
import {install} from '../lib/config.mjs';
const project=fixture(`extends Node
func _ready():
	var rect=RectangleShape2D.new()
	rect.size=Vector2(2,96)
	$Wall/Shape.shape=rect
	var area=CircleShape2D.new()
	area.radius=10
	$Sensor/Shape.shape=area
	var box=BoxShape3D.new()
	box.size=Vector3(2,2,2)
	$Cube/Shape.shape=box
`,`
[node name="Wall" type="StaticBody2D" parent="." groups=["solids"]]
position = Vector2(112, 60)
[node name="Shape" type="CollisionShape2D" parent="Wall"]
[node name="Sensor" type="Area2D" parent="." groups=["solids"]]
position = Vector2(150, 50)
collision_layer = 2
[node name="Shape" type="CollisionShape2D" parent="Sensor"]
[node name="Hidden" type="Node2D" parent="." groups=["solids"]]
position = Vector2(113, 59)
visible = false
[node name="Camera2D" type="Camera2D" parent="."]
position = Vector2(112, 60)
zoom = Vector2(1.5, 1.5)
enabled = true
[node name="Cube" type="StaticBody3D" parent="." groups=["solids"]]
position = Vector3(0,0,-5)
[node name="Shape" type="CollisionShape3D" parent="Cube"]
[node name="Behind" type="Marker3D" parent="."]
position = Vector3(0,0,4)
[node name="Camera3D" type="Camera3D" parent="."]
current = true
`);
const config=path.join(project,'project.godot');
fs.writeFileSync(config,fs.readFileSync(config,'utf8').replace('[display]','[display]\nwindow/stretch/mode="canvas_items"'));
const c=new Client(project),owned=new Map(),r={ok:false,checks:[]},id='spatial';
const call=(tool,args={})=>c.runtime(id,tool,{...args,timeout:20000});
const world=(op,options,code)=>c.call('world',{op,options,instance:id},code);
const check=(name,b)=>{assert(b,name);r.checks.push(name)};
const route={from:[30,60],to:[170,60],bounds:[10,10,180,150],step:12,radius:3};
const walk=(options={},code)=>world('route2d',{...route,...options},code);
const near=(a,b)=>Math.abs(a-b)<.01;
try{
 install({project_path:project});r.server=(await c.init()).serverInfo;r.version=(await c.call('doctor')).version;
 const launch=await call('launch',{headless:true,wait:true,fixed_fps:60,start_paused:true});assert(!launch.reused);owned.set(id,launch.pid);
 await call('time',{op:'step',kind:'physics',frames:4});
 const before=await call('inspect',{op:'status'});
 const q=await world('nearby',{origin:[112,60],group:'solids',radius:60,limit:2});r.nearby=q;
 check('distance order, scene group, dimension, limit',q.count===3&&q.truncated&&q.items[0].path==='/root/Main/Wall'&&q.items[1].path==='/root/Main/Hidden');
 const selected=await world('nearby',{origin:[100,60],class:'CollisionObject2D',only_visible:true,radius:14});
 check('inherited type and visibility filters',selected.count===1&&selected.items[0].class==='StaticBody2D');
 const in3=await world('nearby',{origin:[0,0,0],group:'solids',radius:8});
 check('3D match independent of 2D',in3.count===1&&in3.items[0].distance===5);
 const v2=await world('screen',{view:'2d',targets:['Wall','Sensor'],point:[210,130]});r.projection2d=v2;
 check('2D canvas transform round trip to exact body',near(v2.world[0],112)&&near(v2.world[1],60)&&near(v2.targets[0].screen[0],210)&&v2.hits[0].path.endsWith('/Wall'));
 const sensor=await world('screen',{view:'2d',areas:true,mask:2,point:v2.targets[1].screen});
 check('areas included by request',sensor.hits[0].path.endsWith('/Sensor'));
 const v3=await world('screen',{view:'3d',targets:['Cube','Behind'],point:[210,130]});r.projection3d=v3;
 check('3D frustum and ray surface',near(v3.targets[0].screen[0],210)&&v3.targets[0].in_frame&&v3.targets[1].behind&&!v3.targets[1].screen&&v3.hits[0].path.endsWith('/Cube')&&near(v3.hits[0].distance,4));
 check('3D collision exclusion',!(await world('screen',{view:'3d',point:[210,130],exclude:['Cube']})).hits.length);
 await world('screen',{view:'2d',targets:['Cube']},'INVALID_ARGUMENT');
 await world('screen',{view:'2d',point:[900,0]},'INVALID_ARGUMENT');
 await walk({step:.01},'INVALID_ARGUMENT');await walk({bounds:[0,0,900,900],step:1},'INVALID_ARGUMENT');
 check('bounds, dimension and cost guards',true);
 const detour=await walk();r.detour=detour;
 check('swept disk detours past thin wall',detour.reachable&&detour.reason==='DETOUR'&&detour.distance>140&&detour.points.length>2&&detour.sweeps>detour.tested_centers);
 for(let i=1;i<detour.points.length;i++){
  const segment=await walk({from:detour.points[i-1],to:detour.points[i]});
  assert.equal(segment.reason,'DIRECT');
 }
 check('every returned segment independently clears',true);
 const closed=await walk({bounds:[10,15,180,85]});
 check('thin wall between grid centers blocks route',closed.reason==='NO_GRID_PATH'&&!closed.reachable&&closed.blocked_centers===0&&closed.sweeps>0);
 const end=await walk({to:[112,50]});check('blocked end names collider',end.reason==='END_BLOCKED'&&end.blocker.path.endsWith('/Wall'));
 const start=await walk({from:[150,50],areas:true});check('blocked start names Area2D',start.reason==='START_BLOCKED'&&start.blocker.path.endsWith('/Sensor'));
 check('mask and excluded body open direct path',(await walk({mask:2})).reason==='DIRECT'&&(await walk({exclude:['Wall']})).reason==='DIRECT');
 const after=await call('inspect',{op:'status'});check('read-only queries do not simulate',after.paused&&before.physics_ticks===after.physics_ticks);
 await call('time',{op:'pause',enabled:false});
 await walk({},'BUSY');check('refuse moving world',true);
 r.ok=true;
}catch(e){r.error=e.stack;r.details=e.details;r.project=project;process.exitCode=1}
finally{await stopOwned(project,owned);await c.close();report('spatial',r);if(r.ok)removeFixture(project);console.log(JSON.stringify({...r,nearby:undefined,projection2d:undefined,projection3d:undefined}))}
