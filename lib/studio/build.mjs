import {importEnv} from '../import-env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {godot,addon,install,local,readJSON,invalid,fault} from '../config.mjs';
import {exists,sha,name,str,unique,outDir,under,list,receipt,slash,cloneProject,exec} from './util.mjs';
import {checkCancelled} from '../requests.mjs';
import {modifyText} from './project.mjs';

const suffix=process.platform==='win32'?'.exe':'';
const candidate=(...paths)=>paths.filter(Boolean).find(f=>fs.existsSync(f));
const here=process.env.GP_BUILD_CACHE||(process.platform==='win32'?path.join(process.env.LOCALAPPDATA||os.homedir(),'godot-pipeline'):path.join(os.homedir(),'.local/share/godot-pipeline'));
const platforms={windows:['Windows Desktop','.exe'],linux:['Linux',''],android:['Android','.apk'],web:['Web','.html'],pck:['Windows Desktop','.pck']};
const lines=(s,k)=>new RegExp('^'+k+'\\s*=\\s*"([^"]*)"','m').exec(s)?.[1];
function presets(p){
 const f=local(p,'export_presets.cfg');
 if(!exists(f))return [];
 return fs.readFileSync(f,'utf8').split(/^\[preset\.\d+\]\s*$/m).slice(1).map(s=>({
  name:lines(s,'name'),platform:lines(s,'platform'),features:lines(s,'custom_features'),filter:lines(s,'export_filter'),enabled:!/^disabled=true/m.test(s)
 }));
}
export function configuration(p,o){
 const primary=godot(p);
 const portable=candidate(o.export_engine,process.env.GP_EXPORT_ENGINE,path.join(here,'portable',path.basename(primary)),primary);
 if(o.export_engine&&(!path.isAbsolute(o.export_engine)||!exists(o.export_engine)))invalid('Use a valid absolute Godot export binary');
 const base=portable?path.dirname(portable):'';
 const self=exists(path.join(base,'_sc_'))||exists(path.join(base,'._sc_'));
 const data=self?path.join(base,'editor_data'):
   process.platform==='win32'?path.join(process.env.APPDATA||os.homedir(),'Godot'):
   process.platform==='darwin'?path.join(os.homedir(),'Library/Application Support/Godot'):path.join(process.env.XDG_DATA_HOME||path.join(os.homedir(),'.local/share'),'godot');
 const configDir=process.platform==='linux'&&!self?path.join(process.env.XDG_CONFIG_HOME||path.join(os.homedir(),'.config'),'godot'):data;
 const settings=fs.existsSync(configDir)?fs.readdirSync(configDir).filter(x=>/^editor_settings-4\.\d+\.tres$/.test(x)).sort((a,b)=>b.localeCompare(a,undefined,{numeric:true}))[0]:null;
 const txt=settings?fs.readFileSync(path.join(configDir,settings),'utf8'):'';
 const sdk=candidate(o.sdk,lines(txt,'export/android/android_sdk_path'),process.env.ANDROID_HOME,process.env.ANDROID_SDK_ROOT,path.join(here,'android-sdk'));
 const jdk=candidate(o.jdk,lines(txt,'export/android/java_sdk_path'),process.env.JAVA_HOME);
 const adb=sdk&&path.join(sdk,'platform-tools','adb'+suffix);
 const java=jdk&&path.join(jdk,'bin','java'+suffix);
 const tools=sdk&&path.join(sdk,'build-tools');
 const buildTools=tools&&fs.existsSync(tools)?fs.readdirSync(tools).filter(v=>/^\d/.test(v)).sort((a,b)=>b.localeCompare(a,undefined,{numeric:true}))[0]:null;
 const signer=buildTools&&path.join(tools,buildTools,'lib','apksigner.jar');
 const aapt=buildTools&&candidate(path.join(tools,buildTools,'aapt2'+suffix),path.join(tools,buildTools,'aapt'+suffix));
 const templatedir=path.join(data,'export_templates');
 const templates=fs.existsSync(templatedir)?fs.readdirSync(templatedir,{withFileTypes:true}).filter(e=>e.isDirectory()).map(e=>({version:e.name,files:fs.readdirSync(path.join(templatedir,e.name)).filter(v=>/^(android_|linux_|windows_|web_)/.test(v))})):[];
 return {engine:portable,portable:self,data,templates,sdk,jdk,adb,java,signer,aapt,buildTools,android_ready:!!(java&&adb&&signer&&exists(java)&&exists(adb)&&exists(signer)),debug_keystore:!!candidate(lines(txt,'export/android/debug_keystore'))};
}
function manifest(root,title,skip){
 const files=list(root).filter(f=>f!==skip).map(f=>({path:slash(path.relative(root,f)),bytes:fs.statSync(f).size,sha256:sha(f)}));
 const sbom={bomFormat:'CycloneDX',specVersion:'1.5',serialNumber:'urn:uuid:'+randomUUID(),version:1,
  metadata:{timestamp:new Date().toISOString(),component:{type:'application',name:title}},
  components:files.map(f=>({type:'file',name:f.path,hashes:[{alg:'SHA-256',content:f.sha256}]}))};
 return {format:1,algorithm:'SHA-256',files,bytes:files.reduce((n,f)=>n+f.bytes,0),sbom};
}
function verify(o){
 const dir=fs.realpathSync(o.dir);
 const file=fs.realpathSync(str(o.file)),m=readJSON(file);
 if(!m||m.format!==1||m.algorithm!=='SHA-256'||!Array.isArray(m.files)||m.files.length===0)invalid('Unknown or empty manifest');
 const actual=manifest(dir,'verify',file);
 const index=new Map(actual.files.map(e=>[e.path,e]));
 const changed=[],missing=[];
 const seen=new Set();
 for(const row of m.files){
  if(!/^[a-f0-9]{64}$/.test(row.sha256)||!row.path||seen.has(row.path))invalid('Invalid digest or duplicate file');
  seen.add(row.path);
  const current=index.get(row.path);
  if(!current)missing.push(row.path);
  else if(row.bytes!==current.bytes||row.sha256!==current.sha256)changed.push(row.path);
  index.delete(row.path);
 }
 const extra=[...index.keys()];
 return {passed:!(missing.length||changed.length||extra.length),count:m.files.length,changed,missing,extra,file};
}
async function devices(c,command=exec){
 if(!c.adb||!exists(c.adb))throw fault('SDK_MISSING','Android platform tools not found');
 const r=await command(c.adb,['devices','-l'],{timeout:15000});
 if(r.exit)throw fault('ADB',r.log);
 const devices=r.log.split(/\r?\n/).map(x=>/^(\S+)\s+(device|offline|unauthorized|recovery|bootloader|sideload|no permissions)\b(.*)$/.exec(x)).filter(Boolean).map(m=>({serial:m[1],status:m[2],info:m[3].trim()}));
 return {devices,count:devices.length};
}
async function apk(c,file){
 if(!c.java||!c.signer||!exists(c.java)||!exists(c.signer))throw fault('SDK_MISSING','Need Java and apksigner');
 const v=await exec(c.java,['-jar',c.signer,'verify','--verbose','--print-certs',file],{timeout:60000});
 if(v.exit)throw fault('SIGNATURE','APK signature verification failed',v.log.slice(-500));
 const result={verified:true,certificate_sha256:v.log.match(/certificate SHA-256 digest:\s*([0-9a-f]{64})/i)?.[1],schemes:v.log.split(/\r?\n/).filter(x=>/^Verified using .*true$/.test(x))};
 if(c.aapt&&exists(c.aapt)){
  const info=await exec(c.aapt,['dump','badging',path.basename(file)],{cwd:path.dirname(file),timeout:30000});
  if(info.exit)throw fault('APK_METADATA','APK metadata unavailable');
  result.package=info.log.match(/^package: name='([^']+)'/m)?.[1];
  result.architectures=info.log.match(/^native-code: (.+)$/m)?.[1];
  result.target_sdk=info.log.match(/^targetSdkVersion:'(\d+)'/m)?.[1];
  result.min_sdk=info.log.match(/^(?:minSdkVersion|sdkVersion):'(\d+)'/m)?.[1];
  result.launch_activity=info.log.match(/^launchable-activity: name='([^']+)'/m)?.[1];
  result.version=info.log.match(/^package: [^\r\n]+versionName='([^']+)'/m)?.[1];
  result.debuggable=/^application-debuggable/m.test(info.log);
  result.warnings=info.log.split(/\r?\n/).filter(s=>/^warn:/i.test(s));
  if(!result.launch_activity&&path.basename(c.aapt).startsWith('aapt2')){
   const tree=await exec(c.aapt,['dump','xmltree',path.basename(file),'--file','AndroidManifest.xml'],{cwd:path.dirname(file),timeout:30000});
   if(tree.exit)throw fault('APK_METADATA','Unable to read AndroidManifest');
   for(const section of tree.log.split(/^\s*E: activity(?:-alias)? \(/m).slice(1)){
    const block=section.split(/^\s*E: (?:receiver|service|provider|meta-data) \(/m)[0];
    if(!block.includes('android.intent.action.MAIN')||!block.includes('android.intent.category.LAUNCHER'))continue;
    result.launch_activity=block.match(/android:name\([^)]*\)="([^"]+)"/)?.[1];
    result.exported=/android:exported\([^)]*\)=true/.test(block);
    if(result.launch_activity)break;
   }
  }
 }
 return result;
}
export async function deploy(p,c,o,command=exec){
 const file=local(p,str(o.file));
 if(!exists(file)||!file.toLowerCase().endsWith('.apk')||sha(file)!==str(o.expected))invalid('Expected an APK and its SHA-256');
 if(!/^[\w.:-]+$/.test(str(o.serial)))invalid('Specify a single device serial');
 const device=(await devices(c,command)).devices.find(d=>d.serial===o.serial&&d.status==='device');
 if(!device)throw fault('NO_DEVICE','No authorized device with that serial');
 const signature=await apk(c,file);
 const pkg=signature.package;
 if(!pkg||!/^[A-Za-z][A-Za-z0-9_.]+$/.test(pkg))throw fault('APK_METADATA','No valid Android package id');
 if(o.package_id&&o.package_id!==pkg)throw fault('CONFLICT','Android package id mismatch');
 const args=['-s',o.serial,'shell'];
 const prop=async key=>{
  const r=await command(c.adb,[...args,'getprop',key],{timeout:10000});
  if(r.exit||!r.log.trim())throw fault('ADB','Missing getprop '+key);
  return r.log.trim();
 };
 const api=Number(await prop('ro.build.version.sdk')),abis=(await prop('ro.product.cpu.abilist')).split(',').map(s=>s.trim());
 const required=[...(signature.architectures??'').matchAll(/'([^']+)'/g)].map(x=>x[1]);
 const compatibility={api,abis,required,min_sdk:Number(signature.min_sdk)};
 if(!Number.isSafeInteger(api)||!Number.isSafeInteger(compatibility.min_sdk))throw fault('APK_METADATA','Unknown API level');
 if(api<compatibility.min_sdk||required.length&&!abis.some(a=>required.includes(a)))throw fault('INCOMPATIBLE','Android API or architecture mismatch',compatibility);
 if(!o.apply)return {device,signature,file,compatibility,applied:false};
 if(sha(file)!==o.expected)throw fault('CONFLICT','APK changed');
 const r=await command(c.adb,['-s',o.serial,'install',...(o.replace===true?['-r']:[]),file],{timeout:p.timeout});
 if(r.exit||!/\bSuccess\b/.test(r.log))throw fault('INSTALL_FAILED',r.log);
 const result={device,signature,file,compatibility,applied:true};
 const location=await command(c.adb,[...args,'pm','path',pkg]);
 result.package_paths=location.log.split(/\r?\n/).filter(v=>v.startsWith('package:'));
 if(location.exit||!result.package_paths.length)throw fault('ADB','Installation acknowledged but package unavailable',result);
 if(o.launch===true){
  const resolved=await command(c.adb,[...args,'cmd','package','resolve-activity','--brief','-a','android.intent.action.MAIN','-c','android.intent.category.LAUNCHER',pkg]);
  const activity=resolved.log.trim().split(/\r?\n/).at(-1);
  if(!activity.startsWith(pkg+'/')||!/^[A-Za-z0-9_.]+\/[A-Za-z0-9_.]+$/.test(activity))throw fault('ADB','No launcher activity',resolved.log.slice(-500));
  const started=await command(c.adb,[...args,'am','start','-W','-n',activity],{timeout:90000});
  result.start={activity,details:started.log,success:!started.exit&&/Status: ok/i.test(started.log)};
  if(!result.start.success)throw fault('ADB','Launch not verified',result);
  const proc=await command(c.adb,[...args,'pidof',pkg]);
  if(proc.exit||!/^\d+(\s+\d+)*$/.test(proc.log.trim()))throw fault('ADB','Launched package did not remain running',result);
  result.pid=proc.log.trim();
 }
 return result;
}
function presetText(n,platform,key,o,label){
 const id=o.package_id??'org.godotpipeline.'+label.replace(/[^a-z0-9]/gi,'').toLowerCase();
 if(platform==='android'&&!/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*){1,}$/.test(id))invalid('Invalid Android package_id');
 const arches=o.architectures??['arm64-v8a','x86_64'];
 const all=['armeabi-v7a','arm64-v8a','x86','x86_64'];
 if(!Array.isArray(arches)||!arches.length||arches.some(x=>!all.includes(x)))invalid('Unsupported Android architecture');
 const head=['[preset.'+n+']','name="'+key+'"','platform="'+platforms[platform][0]+'"','runnable=true','dedicated_server=false','custom_features=""','export_filter="all_resources"',
 'include_filter=""','exclude_filter="addons/godot_pipeline/*,.godot/*,export_credentials.cfg"','export_path=""','encryption_include_filters=""','encryption_exclude_filters=""',
 'encrypt_pck=false','encrypt_directory=false','script_export_mode=2','','[preset.'+n+'.options]','custom_template/debug=""','custom_template/release=""'];
 if(platform==='android'){
  head.push('gradle_build/use_gradle_build=false','package/unique_name="'+id+'"','package/name='+JSON.stringify(label),'package/signed=true','version/code=1','version/name="1.0"',
    'permissions/internet=false','screen/immersive_mode=true',...all.map(x=>'architectures/'+x+'='+arches.includes(x)));
 }else if(platform==='web'){
  head.push('variant/extensions_support=false','variant/thread_support='+(o.threads??false),'vram_texture_compression/for_desktop=true','vram_texture_compression/for_mobile=false',
   'html/export_icon=true','html/canvas_resize_policy=2','html/focus_canvas_on_start=true','html/experimental_virtual_keyboard=false','progressive_web_app/enabled=false');
 }else{
  head.push('binary_format/architecture="x86_64"','binary_format/embed_pck=false','debug/export_console_wrapper=0','texture_format/s3tc_bptc=true');
  if(platform==='windows')head.push('application/modify_resources=false','codesign/enable=false');
 }
 return head.join('\n')+'\n\n';
}

function logSafe(s){
 return s.replace(/((?:password|keystore_pass|token|secret|credential)[^=\n]{0,10}=)[^\n]*/gi,'$1<redacted>');
}
async function exportProject(ctx,c){
 const {p,o}=ctx;
 if(!c.engine||!exists(c.engine))throw fault('ENGINE_MISSING','Godot executable required');
 if(!Array.isArray(o.platforms)||!o.platforms.length||o.platforms.some(k=>!Object.hasOwn(platforms,k))||new Set(o.platforms).size!==o.platforms.length)invalid('Select distinct platforms');
 if(o.debug!==undefined&&typeof o.debug!=='boolean')invalid('debug must be boolean');
 const debug=o.debug??true;
 if(o.platforms.includes('android')&&!c.android_ready)throw fault('SDK_MISSING','Configure Android SDK & Java for the export engine');
 const label=name(o.name??'GodotGame');
 if(o.threads!==undefined&&(typeof o.threads!=='boolean'||!o.platforms.includes('web')))invalid('threads is a Web-only boolean');
 if(!o.dir)invalid('Choose an absolute output folder');
 const {destination}=await import('./review.mjs');
 const dir=unique(destination(ctx),'export');
 if(under(p.project_path,dir))invalid('Build directory must be outside the project');
 const stage=path.join(dir,'project'),artifacts=outDir(path.join(dir,'artifacts')),logs=outDir(path.join(dir,'logs'));
 const cp=cloneProject(p,stage,true);
 install(cp,true);
 const bridge=local(cp,addon);
 if(under(stage,bridge)&&!fs.lstatSync(bridge,{throwIfNoEntry:false})?.isSymbolicLink())fs.rmSync(bridge,{recursive:true,force:true});
 const config=fs.readFileSync(local(cp,'project.godot'),'utf8');
 if(config.includes('res://addons/godot_pipeline/'))throw fault('UNSAFE_EXPORT','Project still references the MCP bridge');
 if(o.platforms.includes('android')){
  let txt=config;
  if(!/^\[rendering\]/m.test(txt))txt+='\n[rendering]\n';
  txt=modifyText(txt,{op:'set_setting',section:'rendering',key:'textures/vram_compression/import_etc2_astc',value:true});
  if(o.android_renderer){
   if(!['mobile','gl_compatibility','forward_plus'].includes(o.android_renderer))invalid('Unsupported Android renderer');
   txt=modifyText(txt,{op:'set_setting',section:'rendering',key:'renderer/rendering_method.android',value:o.android_renderer});
  }
  fs.writeFileSync(local(cp,'project.godot'),txt);
 }
 if(o.platforms.includes('web')){
  const file=local(cp,'project.godot');
  let text=fs.readFileSync(file,'utf8');
  if(!/^\[rendering\]/m.test(text))text+='\n[rendering]\n';
  text=modifyText(text,{op:'set_setting',section:'rendering',key:'renderer/rendering_method.web',value:'gl_compatibility'});
  fs.writeFileSync(file,text);
 }
 const selected=new Map();
 let body='';
 const known=presets(cp);
 for(const [i,platform] of o.platforms.entries()){
  const key=typeof o.preset==='string'?o.preset:o.preset?.[platform];
  const slot='GP '+platform;
  if(key){
   if(!known.some(x=>x.name===key&&x.enabled&&(platform==='pck'||x.platform===platforms[platform][0])))invalid('Unknown compatible preset '+key);
   selected.set(platform,key);
  }else{
   selected.set(platform,slot);
   body+=presetText(i,platform,slot,o,label);
  }
 }
 if(body&&[...selected.values()].some(k=>!k.startsWith('GP ')))invalid('Use either named or generated presets');
 if(body)fs.writeFileSync(local(cp,'export_presets.cfg'),body);
 const result={dir,artifacts,debug,engine:c.engine,bridge_removed:!fs.existsSync(bridge),presets:presets(cp),platforms:[],passed:false};
 const env={...process.env,...(c.sdk?{ANDROID_HOME:c.sdk,ANDROID_SDK_ROOT:c.sdk}:{}),...(c.jdk?{JAVA_HOME:c.jdk}:{})};
 async function invoke(key,args){
  const log=path.join(logs,key+'.log');
  const r=await exec(c.engine,['--headless','--path',stage,...args],{cwd:stage,env:importEnv(c.engine,env),timeout:p.timeout,limit:6*1024*1024});
  fs.writeFileSync(log,logSafe(r.log));
  const errors=r.log.split(/\r?\n/).filter(s=>/\b(ERROR|SCRIPT ERROR|SHADER ERROR):/.test(s));
  if(r.exit||errors.length)throw fault('EXPORT_FAILED','Godot '+key+' failed',{exit:r.exit,log,diagnostics:logSafe(r.log.slice(-1200))});
  return {log,exit:r.exit,warnings:r.log.split(/\r?\n/).filter(s=>/WARNING:/.test(s)).length};
 }
 try{
  result.import=await invoke('import',['--import']);
  for(const [platform,key] of selected){
   checkCancelled();
   const folder=outDir(path.join(artifacts,platform));
   const file=path.join(folder,label+platforms[platform][1]);
   const data={platform,file,key};
   const detail=await invoke(platform,o._patches?['--export-patch',key,file,'--patches',o._patches.join(',')]:[platform==='pck'?'--export-pack':debug?'--export-debug':'--export-release',key,file]);
   if(!exists(file)||fs.statSync(file).size<(o._patches?16:128))throw fault('EXPORT_FAILED','Missing or empty '+platform+' export',detail);
   Object.assign(data,detail,{bytes:fs.statSync(file).size,sha256:sha(file)});
   if(platform==='web'){
    const {bundle,probe}=await import('./web.mjs');
    const assets=bundle(file);
    data.web={resources:assets.files.size,bytes:assets.bytes,renderer:'gl_compatibility',threads:assets.threads};
    if(o.smoke??true)data.smoke=await probe(assets);
   }
   if(platform==='android'){
    data.apk=await apk(c,file);
    if(o.package_id&&data.apk.package&&o.package_id!==data.apk.package)throw fault('APK_METADATA','Wrong package id');
   }
   if((o.smoke??true)&&((process.platform==='win32'&&platform==='windows')||(process.platform==='linux'&&platform==='linux')||platform==='pck')){
    const smokeLog=path.join(logs,platform+'-smoke.log');
    const exe=platform==='pck'?c.engine:file;
    const params=platform==='pck'?['--main-pack',file]:[];
    if(platform==='linux')fs.chmodSync(file,0o755);
    const r=await exec(exe,['--headless',...params,'--quit-after','20','--log-file',smokeLog],{cwd:folder,timeout:50000});
    const output=logSafe((exists(smokeLog)?fs.readFileSync(smokeLog,'utf8'):'')+'\n'+r.log);
    fs.writeFileSync(smokeLog,output);
    data.smoke={passed:r.exit===0&&/Godot Engine/.test(output)&&!/\b(ERROR|SCRIPT ERROR):/.test(output),log:smokeLog,exit:r.exit};
    if(!data.smoke.passed)throw fault('SMOKE_FAILED','Failed to launch '+platform,{log:smokeLog,exit:r.exit});
   }
   result.platforms.push(data);
  }
  const m=manifest(artifacts,label);
  result.manifest=receipt(path.join(dir,'manifest.json'),m);
  result.sbom=receipt(path.join(dir,'bom.cdx.json'),m.sbom);
  result.verify=verify({file:result.manifest,dir:artifacts});
  result.passed=result.platforms.length===selected.size&&result.verify.passed;
  return result;
 }catch(e){
  result.error={message:e.message,details:e.details};
  throw fault(e.errorCode||'EXPORT_FAILED',e.message,{dir,cause:e.details});
 }finally{
  receipt(path.join(dir,'build.json'),result);
  if(!o.keep_stage&&path.dirname(stage)===dir&&path.basename(stage)==='project'&&!fs.lstatSync(stage).isSymbolicLink())fs.rmSync(stage,{recursive:true,force:true,maxRetries:5});
 }
}
export async function run(ctx){
 const {p,o,op}=ctx;
 if(op==='preview')return (await import('./web.mjs')).preview(ctx);
 if(op==='presets')return {presets:presets(p)};
 if(op==='verify')return verify(o);
 if(op==='manifest'){
  const folder=fs.realpathSync(str(o.dir));
  if(!fs.statSync(folder).isDirectory())invalid('Expected directory');
  return manifest(folder,name(o.name||'GodotGame'),p.report_path?path.resolve(p.report_path):undefined);
 }
 const cfg=configuration(p,o);
 if(op==='doctor')return {...cfg,presets:presets(p),host:process.platform};
 if(op==='apk'){
  const file=local(p,str(o.file));
  if(!exists(file)||!file.toLowerCase().endsWith('.apk'))invalid('Select an APK file');
  const digest=sha(file);
  if(o.expected&&digest!==o.expected)throw fault('CONFLICT','APK checksum mismatch');
  const info=await apk(cfg,file);
  if(sha(file)!==digest||o.package_id&&info.package!==o.package_id)throw fault('CONFLICT','Package changed or unexpected package name');
  return {...info,file,sha256:digest};
 }
 if(op==='devices')return devices(cfg);
 if(op==='deploy')return deploy(p,cfg,o);
 if(op==='patch'){
  if(!Array.isArray(o.patches)||!o.patches.length||o.patches.length>64)invalid('Specify 1..64 previous PCK files');
  const bases=o.patches.map(x=>local(p,str(x)));
  for(const f of bases)if(!exists(f)||!f.endsWith('.pck')||f.includes(','))invalid('Expected local PCK files without commas');
  const sources=bases.map(f=>({file:f,sha256:sha(f)}));
  const result=await exportProject({...ctx,o:{...o,platforms:['pck'],_patches:bases,smoke:false}},cfg);
  result.bases=sources;
  receipt(path.join(result.dir,'base-packs.json'),sources);
  return result;
 }
 return exportProject({...ctx,o:{...o,_patches:null}},cfg);
}
