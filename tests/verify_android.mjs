// Test the device-facing contract separately from real APK metadata checks.
// No ADB daemon, user hardware or emulator is contacted in this test.
import path from 'node:path';
import assert from 'node:assert/strict';
import {configuration,deploy} from '../lib/studio/build.mjs';
import {sha} from '../lib/studio/util.mjs';
import {report,Client} from './testkit.mjs';
const [project,file]=process.argv.slice(2);
assert(path.isAbsolute(project)&&path.isAbsolute(file));
const p={project_path:project,timeout:90000};
const c=new Client(project);
const cfg=configuration(p,{});
const expected=sha(file);
const r={ok:false,device:'simulated transport only',checks:[]},trace=[];
const check=(key,v)=>{assert(v,key);r.checks.push(key)};
try{
 await c.init();
 const real=await c.call('build',{op:'apk',options:{file,expected},timeout:90000});
 r.apk=real;
 check('Android SDK, signature and manifest',real.verified&&real.target_sdk==='36'&&real.min_sdk==='24'&&real.launch_activity&&real.exported&&real.architectures.includes('arm64-v8a')&&real.architectures.includes('x86_64')&&/^[a-f0-9]{64}$/.test(real.certificate_sha256)&&real.schemes.length>=2);
 const serial='fixture-5555',params={file,expected,serial,package_id:real.package};
 let abi='x86_64,arm64-v8a',api='35';
 const answer=log=>({exit:0,log});
 async function adb(tool,args){
  assert.equal(tool,cfg.adb);
  trace.push(args);
  if(args[0]==='devices')return answer('List of devices attached\n'+serial+' device product:fixture\nother unauthorized\nlab111 offline\n');
  assert.deepEqual(args.slice(0,2),['-s',serial]);
  if(args[2]==='install'){
   assert.deepEqual(args.slice(3),[file]);
   return answer('Success');
  }
  assert.equal(args[2],'shell');
  switch(args[3]){
   case 'getprop':return answer(args[4]==='ro.build.version.sdk'?api:abi);
   case 'pm':return answer('package:/data/app/mock/base.apk');
   case 'cmd':return answer(real.package+'/'+real.launch_activity);
   case 'am':return answer('Status: ok\nActivity: '+real.launch_activity);
   case 'pidof':return answer('3210');
   default:throw Error('Unexpected command');
  }
 }
 await assert.rejects(()=>deploy(p,cfg,{...params,serial:'other',apply:true},adb),{errorCode:'NO_DEVICE'});
 await assert.rejects(()=>deploy(p,cfg,{...params,serial:'lab111',apply:true},adb),{errorCode:'NO_DEVICE'});
 await assert.rejects(()=>deploy(p,cfg,{...params,expected:'0'.repeat(64),apply:true},adb),{errorCode:'INVALID_ARGUMENT'});
 check('offline, unauthorized and stale artifact rejected',trace.length===2);
 abi='x86';
 await assert.rejects(()=>deploy(p,cfg,{...params,apply:true},adb),{errorCode:'INCOMPATIBLE'});
 abi='x86_64,arm64-v8a';api='22';
 await assert.rejects(()=>deploy(p,cfg,{...params,apply:true},adb),{errorCode:'INCOMPATIBLE'});
 api='35';
 const preview=await deploy(p,cfg,params,adb);
 check('ABI, minimum API and dry run prevent installation',!preview.applied&&!trace.some(x=>x.includes('install')));
 const accepted=await deploy(p,cfg,{...params,apply:true,launch:true},adb);
 check('fixture confirms install, launch and pid check',trace.filter(x=>x.includes('install')).length===1&&accepted.applied&&accepted.start.success&&accepted.pid==='3210');
 r.ok=true;r.trace=trace;
 console.log(JSON.stringify({ok:r.ok,checks:r.checks,launch:real.launch_activity,warning:real.warnings}));
}catch(e){r.error=e.stack;console.error(e);process.exitCode=1}
finally{await c.close();report('android',r)}
