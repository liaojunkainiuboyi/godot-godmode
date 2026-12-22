import {invalid} from '../config.mjs';
import {vec,str,bounded,nint} from './util.mjs';
const choose=(o,keys)=>{
 for(const key of Object.keys(o))if(!keys.split(' ').includes(key))invalid('Unknown '+key+' option');
};
const point=(v,n)=>{vec(v,n);if(v.some(x=>Math.abs(x)>1e8))invalid('Value outside world query range')};
export async function run({op,o,live}){
 const base='path mask exclude areas';
 for(const key of ['path','class','group','query','camera'])if(key in o&&str(o[key],key).length>1024)invalid('Shorten '+key);
 if('mask'in o)nint(o.mask,1,4294967295);
 for(const k of ['areas','only_visible'])if(k in o&&typeof o[k]!=='boolean')invalid(k+' must be boolean');
 if('exclude'in o){
  if(!Array.isArray(o.exclude)||o.exclude.length>128)invalid('Use up to 128 excluded nodes');
  for(const p of o.exclude)str(p,'excluded node path');
 }
 if('limit'in o)nint(o.limit,1,500);
 if('radius'in o)bounded(o.radius,.001,1e6,'radius');
 if(op==='route2d'){
  choose(o,base+' from to bounds radius step margin');
  point(o.from,2);point(o.to,2);point(o.bounds,4);
  const [x,y,w,h]=o.bounds,step=bounded(o.step??16,.1,100000,'step');
  if(w<=0||h<=0||(Math.floor(w/step)+1)*(Math.floor(h/step)+1)>6400)invalid('Search area must contain 1..6400 grid centers');
  if([o.from,o.to].some(([a,b])=>a<x||a>x+w||b<y||b>y+h))invalid('Both endpoints must be inside the search area');
  if(o.margin!==undefined)bounded(o.margin,0,10000,'margin');
 }else if(op==='nearby'){
  choose(o,'path origin class group query limit radius only_visible');
  if(!Array.isArray(o.origin)||![2,3].includes(o.origin.length))invalid('Expected origin [x,y] or [x,y,z]');
  point(o.origin,o.origin.length);
 }else if(op==='screen'){
  choose(o,base+' view targets point camera length limit');
  if(!['2d','3d'].includes(o.view))invalid('Choose view 2d or 3d');
  if(o.view==='2d'&&('camera'in o||'length'in o))invalid('camera and length apply to 3d only');
  if('length'in o)bounded(o.length,.001,1e7,'ray length');
  if('point'in o)point(o.point,2);
  if('targets'in o){
   if(!Array.isArray(o.targets)||o.targets.length<1||o.targets.length>128)invalid('Choose 1..128 targets');
   for(const path of o.targets)str(path,'target path');
  }else if(!o.point)invalid('Choose a point or targets');
 }
 return live('runtime','world.'+op,o);
}
