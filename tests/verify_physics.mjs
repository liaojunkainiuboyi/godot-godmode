import {Client,fixture,removeFixture,report,stopOwned} from './testkit.mjs';
import {execute} from '../lib/commands.mjs';
import assert from 'node:assert/strict';
// A 3 m/s, undamped, zero-gravity RigidBody. This probes actual server
// integration separately from ordinary Node._physics_process invocation counts.
const dir=fixture([
 'extends Node','var body: RigidBody3D','var ticks := 0',
 'func _ready():','    Engine.physics_ticks_per_second = 60',
 '    body = RigidBody3D.new()','    body.name = "Probe"',
 '    body.gravity_scale = 0.0','    body.linear_damp_mode = RigidBody3D.DAMP_MODE_REPLACE',
 '    body.linear_damp = 0.0','    body.can_sleep = false',
 '    var shape := CollisionShape3D.new()','    shape.shape = BoxShape3D.new()',
 '    body.add_child(shape)','    add_child(body)' ,'    body.linear_velocity = Vector3(3,0,0)',
 '    var actor := CharacterBody2D.new()','    actor.name = "Mover"','    add_child(actor)',
 '    var circle := CollisionShape2D.new()','    circle.shape = CircleShape2D.new()','    actor.add_child(circle)',
 '    var wall := StaticBody2D.new()','    wall.name = "Wall"','    wall.position = Vector2(100,0)','    add_child(wall)',
 '    var wall_shape := CollisionShape2D.new()','    wall_shape.shape = RectangleShape2D.new()','    wall.add_child(wall_shape)',
 'func _physics_process(_delta):','    ticks += 1','    $Mover.velocity = Vector2(600,0)','    $Mover.move_and_slide()',
 'func measure():','    var x: Transform3D = PhysicsServer3D.body_get_state(body.get_rid(),PhysicsServer3D.BODY_STATE_TRANSFORM)',
 '    return [ticks,body.position.x,x.origin.x]'
].join('\n'));
const c=new Client(dir),owned=new Map(),instance='rigid';
const run=(tool,args)=>c.runtime(instance,tool,args);
const measure=async()=>(await run('inspect',{op:'call',path:'/root/Main',method:'measure'})).value;
const step=frames=>run('time',{op:'step',kind:'physics',frames});
const r={ok:false,samples:[]};
try{
  await execute('install',{project_path:dir});
  await c.init();
  const game=await run('launch',{headless:true,wait:true,start_paused:true,max_fps:30});
  owned.set(instance,game.pid);
  r.initial=await measure();
  await step(3);
  r.warm=await measure();
  for(const fps of [30,60,120]){
    await run('eval',{code:'Engine.max_fps = '+fps});
    for(const n of [1,5,10]){
      const before=await measure();
      const s=await step(n);
      const after=await measure();
      const later=await measure();
      const row={fps,n,before,after,expected:n*3/60,delta:after[2]-before[2],scene_delta:after[1]-before[1],frozen:JSON.stringify(after)===JSON.stringify(later)};
      row.pass=after[0]-before[0]===n&&s.paused&&row.frozen&&Math.abs(row.delta-row.expected)<0.0001&&Math.abs(row.scene_delta-row.expected)<0.0001;
      r.samples.push(row);
    }
  }
  const actor='/root/Main/Mover';
  r.contact=await run('inspect',{op:'contacts',path:actor});
  const ray={op:'raycast',from:[0,0],to:[200,0],path:actor};
  r.ray=await run('inspect',ray);
  const masked=await run('inspect',{...ray,collision_mask:0});
  r.ray3d=await run('inspect',{op:'raycast',from:[0,0,0],to:[6,0,0]});
  r.ok=r.samples.every(x=>x.pass)&&r.ray.hit&&r.ray.dimension===2&&r.ray.path==='/root/Main/Wall'&&
    r.ray3d.hit&&r.ray3d.path==='/root/Main/Probe'&&!masked.hit&&r.contact.wall&&r.contact.contacts.some(x=>x.path===r.ray.path);
}catch(e){r.error=e.stack;r.details=e.details;}
finally{
  await stopOwned(dir,owned);
  await c.close();
  removeFixture(dir);
  report('physics',r);console.log(JSON.stringify(r));assert.ok(r.ok);
}
