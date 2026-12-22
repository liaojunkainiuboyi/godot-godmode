// Optional release integration. Pass paths to unmodified addon roots via
// GP_TEST_GUT and GP_TEST_GDUNIT. No framework is installed into user projects.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {Client,fixture,removeFixture,report,out} from './testkit.mjs';
const checks=[];
for(const [framework,addon,src] of [['native'],['gut','gut',process.env.GP_TEST_GUT],['gdunit4','gdUnit4',process.env.GP_TEST_GDUNIT]]){
 if(addon&&!src)continue;
 const project=fixture('extends Node\n');
 const c=new Client(project);
 try{
  const dir=path.join(out,'frameworks');
  if(src)fs.cpSync(src,path.join(project,'addons',addon),{recursive:true});
  await c.init();
  const op=opts=>c.call('qa',{op:'tests',options:{framework,dir,...opts},timeout:90000});
  const create=await op({action:'create',name:'room',apply:true});
  const list=await op({action:'list'});
  assert(list.installed[framework]&&list.total===1&&create.applied);
  const file=path.join(project,create.file.slice(6));
  for(const good of [true,false]){
   if(!good)fs.writeFileSync(file,create.source.replace('var ok := is_instance_valid(node)','var ok := false').replace('if ok:', 'if is_instance_valid(node):'));
   const res=await op({action:'run',...(good?{}:{file:create.file})});
   console.log(JSON.stringify({framework,good,passed:res.passed,exit:res.exit,total:res.total,failed:res.failed,errors:res.errors,log:res.log}));
   assert(res.total===1&&res.passed===good&&res.failed===(good?0:1)&&res.junit&&fs.existsSync(res.junit));
   checks.push({framework,good,...res});
  }
 }finally{await c.close();removeFixture(project)}
}
report('frameworks',{ok:true,checks});
