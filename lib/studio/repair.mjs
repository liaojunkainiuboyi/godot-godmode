import fs from 'node:fs';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {install,endpoint,local,invalid,fault,listRuntimeInstances} from '../config.mjs';
import {outsideRequest,checkCancelled} from '../requests.mjs';
import {unique,projectPath,exists,resource,sha,hash,vec,str,receipt,cloneProject,ensureIdle,under} from './util.mjs';
import {commit,recover} from './journal.mjs';
import {planEdits} from './project.mjs';
import {inspectGLB} from './glb.mjs';

function planFor(p,r){
 const key=r.path;
 const f=projectPath(p,key);
 if(!exists(f)||resource(p,f).startsWith('res://addons/'))invalid('Repair an existing project file outside addons');
 const digest=sha(f);
 if(r.expected&&digest!==r.expected)throw fault('CONFLICT','Repair precondition failed',{path:key,actual:digest});
 let edit={op:'set_node',path:key,expected:digest,node:r.node};
 switch(r.type){
  case 'set_node':Object.assign(edit,{key:r.key,value:r.value});break;
  case 'disable_collision':
  case 'enable_collision':Object.assign(edit,{key:'disabled',value:r.type==='disable_collision'});break;
  case 'replace_text':Object.assign(edit,{op:'replace',find:r.find,replace:r.replace,count:r.count??1});break;
  case 'correct_transform':{
   const xf=r.transform?{type:'Transform3D',args:vec(r.transform,12)}:null;
   const field=xf?'transform':r.key??'position';
   if(!xf&&!['position','rotation','scale','rotation_degrees'].includes(field))invalid('Unsupported transform property');
   Object.assign(edit,{key:field,value:xf||{type:'Vector3',args:vec(r.value)}});break;
  }
  case 'replace_asset':{
   if(!key.endsWith('.glb'))invalid('replace_asset expects an imported GLB');
   const source=local(p,str(r.source));
   const model=inspectGLB(source);
   const data=fs.readFileSync(source);
   if(hash(data)!==model.sha256)throw fault('CONFLICT','Replacement changed');
   return [{path:key,expected:digest,data}];
  }
  default:invalid('Unknown repair recipe');
 }
 return planEdits(p,[edit]);
}
async function prove(ctx,p,v,folder,phase){
 const instance='proof_'+randomBytes(5).toString('hex');
 const scope={...p,instance};
 const call=(cmd,x={})=>ctx.execute(cmd,{...scope,...x});
 const checks=[];
 let owned;
 const result={phase,checks,passed:false,instance};
 try{
  const start=await call('runtime.launch',{wait:true,max_fps:60,headless:v.headless??true,start_paused:true,seed:v.seed??2004,...(v.scene?{scene:v.scene}:{})});
  owned=start.pid;
  result.scene=start.scene;
  await call('runtime.step',{kind:'physics',frames:12});
  if(v.steps){
   try{const data=await call('runtime.test',{steps:v.steps});checks.push({kind:'scenario',passed:data.passed,data})}
   catch(e){
    if(e.errorCode!=='SCENARIO_FAILED')throw e;
    const last=e.details?.steps?.at(-1);
    if(last?.op!=='assert'&&last?.op!=='compare')throw e;
    checks.push({kind:'scenario',passed:false,error:last});
   }
  }
  if(v.asset){
   const asset=await call('world.asset',{options:v.asset});
   checks.push({kind:'asset',passed:asset.passed,data:asset});
  }
  if(v.scan){
   const grid=await call('world.scan',{options:{...v.scan,grid:false}});
   checks.push({kind:'scan',passed:grid.targets.length>0&&grid.targets.every(g=>g.reachable),data:grid});
  }
  if(v.explore){
   const a=await call('qa.explore',{options:{...v.explore,allow_existing:true,dir:folder}});
   checks.push({kind:'explore',passed:a.passed,data:a});
  }
  if(!checks.length)invalid('Need one or more verification checks');
  result.passed=checks.every(x=>x.passed);
  if(!v.headless&&v.headless!==undefined){
   const output_path=path.join(folder,phase+'.png');
   await call('runtime.capture',{output_path,max_resolution:1280,settle_frames:20,...(v.camera?{pos:v.camera.pos,look_at:v.camera.look_at}:{})});
   result.capture=output_path;
  }
  result.logs=await call('runtime.logs',{limit:80});
  const errors=result.logs.logs?.filter(s=>/error/i.test(s.kind||s.type||''))||[];
  result.errors=errors;
  if(errors.length)result.passed=false;
  receipt(path.join(folder,phase+'.json'),result);
  return result;
 }finally{
  await outsideRequest(async()=>{
   const end=endpoint(scope,'runtime');
   if(end&&(!owned||end.pid===owned))await call('runtime.stop');
  });
 }
}
function infer(p,r,v,base){
 // Infer a single disabled, local collider only. Never guess which wall or
 // door should be deleted based on an obstructed ray.
 if(!v.asset||!base.checks.some(x=>x.kind==='asset'&&x.data.failures.includes('collision')))invalid('No isolated asset collision failure to repair');
 const scene=r.path??base.scene;
 const text=fs.readFileSync(projectPath(p,scene),'utf8');
 const prefix=str(v.asset.path).replace(/^\/root\/[^/]+\//,'')+'/';
 const nodes=[];
 for(const block of text.split(/(?=^\[node )/m)){
  const line=block.split('\n',1)[0];
  if(!line.startsWith('[node ')||!line.includes('type="CollisionShape3D"')||!/^disabled\s*=\s*true\s*$/m.test(block))continue;
  const name=/name="([^"]+)"/.exec(line)?.[1],parent=/parent="([^"]+)"/.exec(line)?.[1];
  const key=parent+'/'+name;
  if(key.startsWith(prefix))nodes.push(key);
 }
 if(nodes.length!==1)throw fault('AMBIGUOUS_REPAIR','Need a unique disabled CollisionShape3D under the failed asset',{nodes});
 return {...r,type:'enable_collision',path:scene,node:nodes[0]};
}
export async function repair(ctx){
 const {p,o,base,execute}=ctx;
 const v=Array.isArray(o.verify)?{steps:o.verify}:o.verify;
 if(!v||typeof v!=='object'||!(v.steps||v.asset||v.scan||v.explore))invalid('Provide verify.steps, verify.asset, verify.scan or verify.explore');
 if(v.steps&&(!Array.isArray(v.steps)||v.steps.some(x=>['set_prop','restore'].includes(x.op))))invalid('Verification cannot inject property fixes');
 if(v.steps&&!v.asset&&!v.scan&&!v.explore&&!v.steps.some(x=>['assert','compare'].includes(x.op)))invalid('Need an observable assertion');
 let r=typeof o.recipe==='string'?{...o,type:o.recipe}:o.recipe;
 if(!r?.type)invalid('Specify recipe.type');
 const expected=o.expected??r.expected;
 if(o.apply===true){
  if(o.allow_original!==true||!expected)invalid('Promoting a proven repair requires allow_original=true and expected SHA-256');
  ensureIdle(p);
 }
 if(under(p.project_path,str(o.dir))||path.resolve(o.dir)===path.resolve(p.project_path))invalid('Use a report directory outside the project');
 const dir=unique(o.dir,'repair'),copy=path.join(dir,'test-project');
 const test=cloneProject(base,copy,true);
 const report=path.join(dir,'repair.json');
 const summary={dir,report,applied:false,passed:false};
 const run=(scope,cmd,args={})=>execute(cmd,{...scope,...args});
 try{
  install({...test,with_runtime_autoload:true});
  await run(test,'script.import');
  const baseline=await prove(ctx,test,v,dir,'before');
  summary.baseline=baseline;
  if(baseline.passed){summary.reason='not_reproduced';return summary}
  if(baseline.checks.every(c=>c.passed)){summary.reason='unrelated_engine_errors';return summary}
  if(r.type==='auto')r=infer(test,r,v,baseline);
  const spec={type:r.type,path:r.path,node:r.node,key:r.key};
  summary.recipe=spec;
  const plan=planFor(p,{...r,expected});
  summary.proposal=commit(p,plan,{label:'verified repair'});
  if(!summary.proposal.files.length){summary.reason='no_change';return summary}
  // The verify copy must have the same preimage as the user project.
  for(const x of plan)if(sha(projectPath(test,x.path))!==x.expected)throw fault('CONFLICT','Copy changed during test');
  commit(test,plan,{apply:true,label:'verify repair'});
  await run(test,'script.import');
  const proof=await prove(ctx,test,v,dir,'fixed');
  summary.proof=proof;
  if(!proof.passed){summary.reason='postcheck_failed';return summary}
  const regression=await prove(ctx,test,v,dir,'retest');
  summary.retest=regression;
  if(!regression.passed){summary.reason='regression_failed';return summary}
  summary.passed=true;
  if(o.apply){
   checkCancelled();
   const tx=commit(p,plan,{label:'verified repair '+r.type,apply:true});
   summary.transaction=tx;
   try{
    await run(base,'script.import');
    const final=await prove(ctx,base,v,dir,'promoted');
    summary.promoted=final;
    if(!final.passed)throw fault('POSTCHECK_FAILED','Restoring previous version');
    summary.applied=true;
   }catch(e){
    summary.passed=false;
    await outsideRequest(async()=>{
     if(tx.id)summary.rollback=recover(p,{id:tx.id,apply:true},true);
     await run({...base,timeout:120000},'script.import').catch(err=>summary.import_error=err.message);
    });
    throw e;
   }
  }
  return summary;
 }catch(e){
  summary.error=e.message;
  throw fault(e.errorCode||'REPAIR_FAILED',e.message,{report,cause:e.details});
 }finally{
  receipt(report,summary);
  if(!o.keep_stage&&!listRuntimeInstances(test).length&&!endpoint(test,'editor')&&path.dirname(copy)===dir&&path.basename(copy)==='test-project'&&!fs.lstatSync(copy).isSymbolicLink())fs.rmSync(copy,{recursive:true,force:true,maxRetries:4});
 }
}
