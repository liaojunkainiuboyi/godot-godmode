import path from 'node:path';
import {fault,invalid,readJSON,local,endpoint} from '../config.mjs';
import {rpc} from '../bridge-client.mjs';
import {outsideRequest,checkCancelled} from '../requests.mjs';
import {vec,bounded,nint,unique,str,receipt} from './util.mjs';
import {randomBytes} from 'node:crypto';
const yawDelta=a=>Math.atan2(Math.sin(a),Math.cos(a));
const dist=(a,b)=>Math.hypot(a[0]-b[0],a[2]-b[2]);
const aim=(a,b)=>Math.atan2(-(b[0]-a[0]),-(b[2]-a[2]));
const action=(name,tick,pressed)=>({kind:'action',action:name,tick,pressed});
const turn=(dx,dy=0)=>({kind:'motion',tick:0,x:400,y:225,dx,dy});
function validateGoal(g){
 vec(g?.pos);if(g.aim)vec(g.aim);
 if(g.target)str(g.target);
 if(g.tolerance!==undefined)bounded(g.tolerance,.05,30);
 if(g.wait_ticks!==undefined)nint(g.wait_ticks,4,600);
 if(g.watch!==undefined)str(g.watch);
}
async function play(ctx,info,fn){
 const {p,execute,base,o}=ctx;
 const instance=p.instance||'gpqa_'+randomBytes(5).toString('hex');
 const scope={...base,instance},prior=endpoint(scope,'runtime');
 if(prior&&o.allow_existing!==true)invalid('Use a new instance or allow_existing=true to drive this runtime');
 const call=(cmd,params={})=>execute(cmd.includes('.')?cmd:'runtime.'+cmd,{...scope,...params});
 let owned,session,resume=false;
 try{
  if(!prior){
   const scene=o.scene||info?.scene;
   const launch=await call('launch',{start_paused:true,headless:o.headless??info?.headless??true,wait:true,
    max_fps:nint(o.max_fps??60,1,360),seed:nint(o.seed??info?.seed??2004,0,2147483647),...(scene?{scene}:{})});
   owned=launch.pid;
  }
  session=endpoint(scope,'runtime');
  if(!session||prior&&session.token!==prior.token||owned&&session.pid!==owned)throw fault('CONFLICT','Unexpected game instance');
  const status=await call('status');
  if(!status.paused){resume=true;await call('pause',{enabled:true})}
  const pose=async(player,camera,goal,target,body={})=>{
   checkCancelled();
   if(session.token!==endpoint(scope,'runtime')?.token)throw fault('CONFLICT','Runtime changed during exploration');
   return rpc(scope,'runtime','world.pose',{options:{...body,path:player,exclude:[player],camera,goal,target}});
  };
  return await fn({pose,scope,call,status,instance,owned,execute,base});
 }finally{
  await outsideRequest(async()=>{
   const end=endpoint(scope,'runtime');
   if(end&&(!session||session.token===end.token)){
    if(owned&&end.pid===owned)await call('stop');
    else if(resume)await call('pause',{enabled:false});
   }
  });
 }
}

async function discover(call,at,o){
 const world=await call('world.survey',{options:{limit:2000}});
 const options=[];
 for(const item of world.doors){
  if(!item.actions.length||!item.visible)continue;
  const [x,y,z]=item.pos;
  const yaw=item.rot[1]*Math.PI/180;
  const normal=[Math.sin(yaw),Math.cos(yaw)];
  const side=(at.pos[0]-x)*normal[0]+(at.pos[2]-z)*normal[1]>0?1:-1;
  const pos=[x+normal[0]*side*1.45,y,z+normal[1]*side*1.45];
  const cart=item.actions.includes('interact');
  options.push({name:item.path.split('/').at(-1),target:item.path,pos,interact:o.interact??false,aim:[x,y+(cart ? .65 : 1.26),z],distance:dist(at.pos,pos)});
 }
 options.sort((a,b)=>a.distance-b.distance);
 return options.slice(0,nint(o.count??5,1,50));
}

async function nextWaypoint(call,pose,goal,player,o,body){
 if(pose.safe_fraction>=.999)return {point:goal.pos,source:'clear_sweep'};
 const a=pose.pos,b=goal.pos;
 const nav=o.use_nav===false?null:await call('world.navigation',{options:{...body,from:a,to:b,snap:o.nav_snap??.85,exclude:[player]}});
 if(nav?.reachable){
  const point=nav.points.find(p=>dist(a,p)>.28);
  if(point)return {point,source:'navigation',nodes:nav.points.length};
 }
 const step=bounded(o.grid_step??.35,.12,2);
 const size=[0,2].map(k=>Math.min(90,Math.abs(a[k]-b[k])*2+10));
 const spacing=Math.max(step,Math.sqrt(size[0]*size[1]/30000));
 const grid=await call('world.scan',{options:{...body,origin:a,exclude:[player],targets:[{pos:b}],size,step:spacing,grid:false,snap:goal.tolerance??o.tolerance??.32}});
 const row=grid.targets[0],point=row?.steps?.find(p=>dist(a,p)>Math.min(.2,step*.6));
 return {point,source:'grid',reason:row?.reason??(!point?'no_route':undefined),blocker:row?.blocker||grid.origin_blocker||pose.obstacle,reachable_cells:grid.reachable,
  navigation:nav?{reason:nav.reason,blocker:nav.blocker}:undefined};
}

export async function explore(ctx){
 const {o}=ctx;
 const player=str(o.player,'absolute player path');
 const dir=unique(o.dir,'exploration');
 const max=nint(o.max_steps??80,1,500),stride=bounded(o.stride??1.5,.1,8),tolerance=bounded(o.tolerance??.32,.05,30);
 const body={radius:bounded(o.radius??.28,.01,5),height:bounded(o.height??1.75,.05,10)};
 const controls={forward:'move_forward',interact:'interact',...o.controls};
 str(controls.forward);str(controls.interact);
 if(o.goals){if(!Array.isArray(o.goals)||o.goals.length>100)invalid('Expected up to 100 goals');o.goals.forEach(validateGoal)}
 return play(ctx,null,async({pose,scope,call,status,owned,instance})=>{
  const get=(goal,target)=>pose(player,o.camera,goal,target,body);
  let at=await get();
  const initial=at;
  // Input.parse_input_event uses physical window units. The viewport
  // converts motion to canvas units before _unhandled_input receives it.
  const [sx,sy]=at.input_scale??[1,1];
  const sens=bounded(o.mouse_radians??at.mouse_sensitivity??.0022,.000001,1);
  const speed=bounded(o.speed??at.walk_speed??3,.01,1000);
  const report={format:1,kind:'input-exploration',started:new Date().toISOString(),scene:status.scene,player,camera:o.camera,
   instance,owned:!!owned,seed:status.seed,headless:at.headless,initial,controls,sensitivity:sens,speed,body,tapes:[],goals:[],dir};
  const file=path.join(dir,'exploration.json');
  const save=()=>receipt(file,report);
  const record=async(label,ticks,events,target)=>{
   checkCancelled();
   const tape={format:1,hz:at.hz,scene:status.scene,ticks,events};
   const result=await call('replay',{tape});
   const after=await get(undefined,target);
   report.tapes.push({label,tape,target,pose:after,events_played:result.events_played});
   at=after;
  };
  if(owned)await record('settle',12,[]);
  if(at._cursor_locked===false)await record('capture_cursor',3,[{kind:'button',button:1,pressed:true,tick:0,x:400,y:225},{kind:'button',button:1,pressed:false,tick:1,x:400,y:225}]);
  const goals=[...(o.goals??[])];
  if(!goals.length||o.discover)goals.push(...await discover(call,at,o));
  if(!goals.length)invalid('No interactable candidates. Supply goals');
  let budget=max;
  for(const [i,goal]of goals.entries()){
   validateGoal(goal);
   const row={name:goal.name||'goal-'+i,target:goal.target,pos:goal.pos,from:at.pos,first_tape:report.tapes.length,plans:[],passed:false};
   report.goals.push(row);
   let stalls=0,best=Infinity,repeats=0;
   const tol=goal.tolerance??tolerance;
   while(budget>0&&dist(at.pos,goal.pos)>tol){
    budget--;
    at=await get(goal.pos,goal.target);
    const plan=await nextWaypoint(call,at,goal,player,o,body);
    row.plans.push(plan);
    if(!plan.point){row.reason=plan.reason||'unreachable';row.blocker=plan.blocker;break}
    const d=dist(at.pos,plan.point);
    const n=Math.max(1,Math.round(Math.min(stride,d)*at.hz/speed));
    const angle=yawDelta(aim(at.pos,plan.point)-at.rot[1]);
    const before=at;
    await record('move:'+row.name,n+2,[turn(-angle*sx/sens),action(controls.forward,1,true),action(controls.forward,n+1,false)],goal.target);
    stalls=dist(before.pos,at.pos)<.04?stalls+1:0;
    const left=dist(at.pos,goal.pos);
    if(left<best-.03){best=left;repeats=0}else repeats++;
    if(stalls>=2||repeats>=9){row.reason='movement_stalled';row.blocker=at.aim?.path||plan.blocker;break}
   }
   row.distance=dist(at.pos,goal.pos);
   row.position=at.pos;
   row.reached=row.distance<=tol&&Math.abs(at.pos[1]-goal.pos[1])<=(o.vertical_tolerance??.6);
   if(!row.reached)row.reason??=budget===0?'step_limit':'wrong_level';
   if(row.reached&&(goal.interact||goal.aim)){
    const point=goal.aim;
    if(point){
     const angle=yawDelta(aim(at.eye,point)-at.view[1]),pitch=Math.atan2(point[1]-at.eye[1],dist(at.eye,point));
     await record('look:'+row.name,4,[turn(-angle*sx/sens,-(pitch-at.view[0])*sy/sens)],goal.target);
    }
    if(goal.interact){
     const intended=goal.target;
     const focused=at._focused_door||at.aim?.path;
     if(intended&&focused!==intended&&!focused?.startsWith(intended+'/')){
      row.reason='focus_mismatch';row.focus=focused||null;
     }else{
      const before=at;
      const prop=goal.watch||['is_open','checked','active','count'].find(k=>before.target?.[k]!==undefined);
      const start=prop&&intended?(await call('get_prop',{path:intended,prop})).value:null;
      const key=typeof goal.interact==='string'?goal.interact:controls.interact;
      await record('interact:'+row.name,goal.wait_ticks??42,[action(key,0,true),action(key,2,false)],intended);
      const end=prop&&intended?(await call('get_prop',{path:intended,prop})).value:null;
      row.interaction={action:key,focus:focused,prop,before:start,after:end,verified:!!(prop&&intended)&&('expect' in goal?end===goal.expect:JSON.stringify(start)!==JSON.stringify(end))};
      if(!row.interaction.verified&&!goal.input_only)row.reason=prop?'state_unchanged':'no_observable_state';
     }
    }
   }
   row.passed=row.reached&&!row.reason;
   row.end_tape=report.tapes.length;
   if(!at.headless&&o.captures!==false){
    row.capture=path.join(dir,'goal-'+(i+1)+'.png');
    await call('capture',{output_path:row.capture,max_resolution:1280,settle_frames:8});
   }
   save();
   if(!budget||!row.passed&&o.stop_on_failure)break;
  }
  report.completed=report.goals.filter(g=>g.passed).length;
  report.requested=goals.length;
  report.passed=report.completed===goals.length;
  report.final=at;
  report.steps=max-budget;
  save();
  return {passed:report.passed,completed:report.completed,requested:goals.length,steps:report.steps,goals:report.goals.map(({plans,...v})=>v),file,full_report:report};
 });
}

export async function replay(ctx){
 const {o,p}=ctx;
 const input=readJSON(local(p,str(o.file,'exploration report')));
 if(input?.kind!=='input-exploration'||input.format!==1||!Array.isArray(input.tapes)||!input.tapes.length||input.tapes.length>1600)invalid('Not a recorded exploration');
 const dir=unique(o.dir,'replay');
 const tolerance=bounded(o.tolerance??.08,0,50);
 const angleTolerance=bounded(o.angle_tolerance??.04,0,Math.PI);
 return play(ctx,input,async({call,pose,status,instance})=>{
  if(status.scene!==input.scene)invalid('Scene differs from recording');
  const report={passed:true,instance,scene:status.scene,recording:o.file,tolerance,angle_tolerance:angleTolerance,checks:[],max_position_error:0};
  const start=await pose(input.player,input.camera,undefined,undefined,input.body);
  const scale=(start.input_scale??[1,1]).map((v,i)=>bounded(v/(input.initial?.input_scale?.[i]??1),1e-6,1e6));
  report.input_ratio=scale;
  for(const entry of input.tapes){
   const tape=structuredClone(entry.tape);
   for(const e of tape.events)if(e.kind==='motion'){
    for(const [axis,ratio] of [['dx',scale[0]],['dy',scale[1]],['x',scale[0]],['y',scale[1]]])if(e[axis]!=null)e[axis]*=ratio;
   }
   const result=await call('replay',{tape});
   const now=await pose(input.player,input.camera,undefined,entry.target,input.body);
   const delta=Math.hypot(...now.pos.map((x,i)=>x-entry.pose.pos[i]));
   const rotation=Math.max(...now.view.map((x,i)=>Math.abs(yawDelta(x-entry.pose.view[i]))));
   const state=JSON.stringify(entry.pose.target)===JSON.stringify(now.target);
   const passed=delta<=tolerance&&rotation<=angleTolerance&&state&&result.events_played===entry.events_played;
   report.max_position_error=Math.max(delta,report.max_position_error);
   report.checks.push({label:entry.label,position_error:delta,angle_error:rotation,state,passed,actual:now});
   report.passed&&=passed;
  }
  const file=receipt(path.join(dir,'replay.json'),report);
  return {file,passed:report.passed,max_position_error:report.max_position_error,count:report.checks.length,failures:report.checks.filter(c=>!c.passed).slice(0,5),full_report:report};
 });
}
