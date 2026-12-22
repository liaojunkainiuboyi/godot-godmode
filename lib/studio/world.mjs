import {invalid,fault,endpoint} from '../config.mjs';
import {bounded,nint,vec,str} from './util.mjs';

export function validate(op,o){
 for(const k of ['origin','from','to','expected_size'])if(k in o)vec(o[k]);
 for(const k of ['layers','mask'])if(k in o)nint(o[k],1,0xffffffff);
 for(const k of ['path','query'])if(k in o)str(o[k],k);
 if(o.exclude!==undefined){
  if(!Array.isArray(o.exclude)||o.exclude.length>512)invalid('Expected exclude node paths');
  for(const p of o.exclude)str(p,'exclude path');
 }
 for(const k of ['height','floor_drop','up','step','radius'])if(k in o)bounded(o[k],.001,1e4,k);
 if((o.height??1.75)<2*(o.radius??.28))invalid('height must be at least capsule diameter');
 for(const k of ['tolerance','snap','clearance','max_step','min_depth','rise','margin'])if(k in o)bounded(o[k],0,1e4,k);
 for(const k of ['expected_meshes','max_shapes','expected_shapes'])if(k in o)nint(o[k],0,30000);
 if('stride' in o)bounded(o.stride,.04,4,'stride');
 if('min_normal_y' in o)bounded(o.min_normal_y,0,1,'min_normal_y');
 if('ground' in o&&typeof o.ground!=='boolean')invalid('ground must be boolean');
 if('edge_budget' in o)nint(o.edge_budget,100,6000000);
 if('triangle_budget' in o)nint(o.triangle_budget,100,2000000);
 if(op==='navigation'){vec(o.from);vec(o.to)}
 if(op==='asset'){
  str(o.path,'asset path');
  for(const k of ['camera_check','require_camera_candidate'])if(k in o&&typeof o[k]!=='boolean')invalid(k+' must be boolean');
  if(o.require_camera_candidate&&o.camera_check===false)invalid('require_camera_candidate requires camera_check');
 }
 if(op==='scan'||op==='route'){
  vec(o.origin);
  const [w,d]=vec(o.size,2),s=o.step??.5;
  if(w<=0||d<=0||(Math.floor(w/s)+1)*(Math.floor(d/s)+1)>40000)invalid('scan must contain at most 40,000 cells with positive dimensions');
 }
 for(const k of ['goals','targets'])if(o[k]!==undefined){
  if(!Array.isArray(o[k])||o[k].length>1000)invalid('Up to 1000 goals');
  for(const x of o[k]){vec(x?.pos);if(x.name!==undefined)str(x.name)}
 }
}
// A connected navmesh can cross a counter. A blocked shortest path on
// that mesh need not make the room unreachable. Keep both pieces of evidence.
export async function run({o,op,live,p,call}){
 if(['nearby','screen','route2d'].includes(op))return (await import('./spatial.mjs')).run({op,o,live});
 if(op==='ui_audit')return (await import('./ui.mjs')).run({o,op,live});
 if(op==='peers'){
  if(Object.keys(o).some(k=>k!=='path'))invalid('Expected path only');
  if('path'in o)str(o.path,'path');
  return live('runtime','world.peers',o);
 }
 if(op==='observe')return (await import('./trace.mjs')).observe({o,live});
 validate(op,o);
 if(op!=='route')return live('runtime','world.'+op,o);
 if(!o.goals?.length||o.goals.length>100||o.ground===false||'from' in o||'targets' in o)
  invalid('Provide origin, size and 1..100 goals for a grounded route check');
 const gridSnap=bounded(o.grid_snap??0,0,10,'grid_snap');
 const {goals,origin,size,step}=o;
 const session=endpoint(p,'runtime');
 const status=await call('runtime.status');
 if(!session||!status.paused||!status.ready||session.pid!==status.pid)throw fault('BUSY','Pause a ready runtime before comparing routes');
 const assertEpoch=()=>{
  if(endpoint(p,'runtime')?.token!==session.token)throw fault('CONFLICT','Runtime changed during route checks');
 };
 const nav=await live('runtime','world.map',{...o,limit:goals.length});
 assertEpoch();
 const grid=await live('runtime','world.scan',{...o,origin,size,step,targets:goals,snap:gridSnap});
 assertEpoch();
 const end=await call('runtime.status');
 if(!end.paused||end.physics_ticks!==status.physics_ticks||end.pid!==status.pid||end.scene!==status.scene)throw fault('CONFLICT','World advanced during route checks');
 if(nav.routes.length!==goals.length||grid.targets.length!==goals.length)throw fault('INCOMPLETE','Missing route evidence');
 const rows=goals.map(({pos,name},i)=>{
  const a=nav.routes[i],b=grid.targets[i],candidate=a.reachable&&a.physics_checked;
  const kind=candidate?'navigation':b.reachable?(b.snapped?'nearby':'grid_detour'):
    grid.origin_status!=='open'?'origin_blocked':b.reason==='outside_grid'?'outside_grid':'no_route_found';
  const points=candidate?a.ground_points:b.steps;
  const last=points.at(-1);
  return {name:name||String(i),goal:pos,kind,found:!!(candidate||b.reachable&&!b.snapped),
   navigation:{connected:!!a.connected,clear:!!candidate,reason:a.reason,blocker:a.blocker,blocked_at:a.blocked_at},
   grid:{reachable:b.reachable,reason:b.reason||b.original_reason,blocker:b.blocker,closest:b.closest,snapped:!!b.snapped},
   points,end_distance:last?Math.hypot(...last.map((x,j)=>x-pos[j])):null};
 });
 const summary={tested:rows.length,found:rows.filter(x=>x.found).length,grid_detours:rows.filter(x=>x.kind==='grid_detour').length,
  cells:grid.cells,samples:nav.samples,physics_ticks:end.physics_ticks,scene:end.scene,
  scope:'Bounded path estimate. Endpoints may be quantized. Use qa.explore to confirm with player input.'};
 return {summary,rows,full_report:{summary,rows,nav,grid}};
}
