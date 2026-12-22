import fs from 'node:fs';
import path from 'node:path';
import {invalid,fault,godot,root,readJSON} from '../config.mjs';
import {exec,cloneProject,unique,exists,str,resource,projectPath,under,receipt,list,slash} from './util.mjs';
import {commit} from './journal.mjs';

const frameworks={native:null,gut:'addons/gut/gut_cmdln.gd',gdunit4:'addons/gdUnit4/bin/GdUnitCmdTool.gd'};
function testFiles(p,o){
 const dir=projectPath(p,o.file??o.folder??'tests');
 if(!fs.existsSync(dir))return [];
 const names=fs.statSync(dir).isFile()?[dir]:list(dir,{project:true});
 return names.filter(f=>/\.gd$/i.test(f)&&fs.statSync(f).size<2048*1024).flatMap(file=>{
  const src=fs.readFileSync(file,'utf8');
  const framework=/^\s*extends\s+GutTest\b/m.test(src)?'gut':/^\s*extends\s+GdUnitTestSuite\b/m.test(src)?'gdunit4':'native';
  const methods=Array.from(src.matchAll(/^[ \t]*func\s+(test_\w+)\s*\(/gm),m=>m[1]);
  if(!methods.length&&!o.file||o.framework&&framework!==o.framework)return [];
  return [{file:resource(p,file),framework,methods}];
 });
}
const esc=v=>String(v).replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;').replaceAll('>','&gt;').replace(/[\0-\x08\x0b\x0c\x0e-\x1f]/g,'');
const unesc=s=>s?.replace(/&(quot|lt|gt|amp|apos);/g,(_,key)=>({quot:'"',lt:'<',gt:'>',amp:'&',apos:"'"})[key])??'';
function xmlCases(xml){
 return Array.from(xml.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase\s*>)/g),([,attrs,body=''])=>{
  const attr=k=>unesc(attrs.match(new RegExp('\\b'+k+'\\s*=\\s*["\\x27]([^"\\x27]*)["\\x27]'))?.[1]);
  const failed=/<(?:failure|error)\b/.test(body),skipped=/<skipped\b/.test(body);
  return {file:attr('file')||attr('classname'),name:attr('name'),duration_ms:Number(attr('time'))*1000,passed:!failed&&!skipped,skipped,message:failed?unesc(body.replace(/<[^>]*>/g,'').trim()).slice(0,3000):''};
 });
}
export async function tests({p,o}){
 const mode=o.action??'list',fw=o.framework??'native';
 if(!Object.hasOwn(frameworks,fw))invalid('Unknown framework');
 if(mode==='create'){
  const key=str(o.name??'scene');
  if(!/^[a-z][a-z0-9_]{0,63}$/.test(key))invalid('Expected snake_case test name');
  const scene=o.scene??'res://main.tscn';
  if(!exists(projectPath(p,scene))||!/^res:\/\/.+\.(tscn|scn)$/i.test(scene))invalid('Expected existing res:// scene');
  const file=o.file??('res://tests/'+(fw==='gdunit4'?key+'_test':'test_'+key)+'.gd');
  if(!file.endsWith('.gd')||fs.existsSync(projectPath(p,file)))invalid('Expected a new .gd file');
  const data=['# Generated smoke test. Add project-specific assertions here.',
   'extends '+({native:'RefCounted',gut:'GutTest',gdunit4:'GdUnitTestSuite'})[fw],'',
   'func test_'+key+'() -> '+(fw==='native'?'bool':'void')+':',
   '\tvar packed := load('+JSON.stringify(scene)+') as PackedScene',
   '\tvar node := packed.instantiate() if packed != null else null',
   '\tvar ok := is_instance_valid(node)',
   '\tif ok:', '\t\tnode.free()', '\t'+({native:'return ok',gut:'assert_true(ok)',gdunit4:'assert_bool(ok).is_true()'})[fw],''].join('\n');
  return {file,framework:fw,source:data,...commit(p,[{path:file,data,expected:null}],{label:'test '+key,apply:o.apply})};
 }
 const suites=testFiles(p,o);
 const installed=Object.fromEntries(Object.entries(frameworks).map(([k,v])=>[k,!v||exists(projectPath(p,v))]));
 if(mode==='list')return {installed,suites:suites.slice(0,o.limit??120),total:suites.length};
 if(mode!=='run')invalid('Unknown tests action');
 const files=suites.filter(s=>s.framework===fw).map(s=>s.file);
 if(!installed[fw])throw fault('UNAVAILABLE','Missing '+frameworks[fw]);
 if(!files.length)throw fault('NO_TESTS','No '+fw+' test suites found in this scope');
 if(files.length>1000)invalid('Select a smaller set of test suites');
 if(under(p.project_path,o.dir??p.project_path)||path.resolve(o.dir??'.')===path.resolve(p.project_path))invalid('Choose a directory outside the project');
 const dir=unique(o.dir,'qa-'+fw),copy=path.join(dir,'project');
 const q=cloneProject(p,copy,true),log=path.join(dir,'engine.log');
 const home=path.join(dir,'userdata');fs.mkdirSync(home);
 const env={...process.env,APPDATA:home,LOCALAPPDATA:home,XDG_DATA_HOME:home,XDG_CACHE_HOME:home,XDG_CONFIG_HOME:home};
 const run=async args=>{
  const result=await exec(godot(p),['--headless','--path',copy,...args],{cwd:copy,timeout:p.timeout??120000,env,limit:4*1024*1024});
  fs.appendFileSync(log,result.log+'\n');return result;
 };
 try{
  const imported=await run(['--import']);
  if(imported.exit!==0||/SCRIPT ERROR:|Failed to load script/.test(imported.log))throw fault('IMPORT_FAILED','Godot import failed',{log,tail:imported.log.slice(-1200)});
  const reportDir=path.join(dir,'reports');
  fs.mkdirSync(reportDir);
  let junit=path.join(reportDir,'results.xml');
  let args;
  if(fw==='native')args=['--script',path.join(root,'lib/studio/test_runner.gd'),'--',receipt(path.join(dir,'inputs.json'),{suites:files,result:slash(path.join(dir,'results.json'))})];
  else if(fw==='gut')args=['-s','res://'+frameworks.gut,'-gexit','-gtest='+files.join(','),'-gjunit_xml_file='+slash(junit)];
  else args=['-s','res://'+frameworks.gdunit4,'--ignoreHeadlessMode','--report-directory',slash(reportDir),'--add',o.file?resource(p,projectPath(p,o.file)):resource(p,projectPath(p,o.folder??'tests'))];
  const timer=performance.now();
  const raw=await run(args);
  let cases;
  if(fw==='native'){
   cases=readJSON(path.join(dir,'results.json'))??[];
   if(!Array.isArray(cases))throw fault('TEST_OUTPUT','Invalid result',{log});
   fs.writeFileSync(junit,'<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="GodotPipeline" tests="'+cases.length+'" failures="'+cases.filter(x=>!x.passed).length+'">\n'+cases.map(t=>'  <testcase classname="'+esc(t.file)+'" name="'+esc(t.name)+'" time="'+t.duration_ms/1000+'">'+(t.passed?'':'<failure message="'+esc(t.message)+'"/>')+'</testcase>').join('\n')+'\n</testsuite>\n');
  }else {
   if(fw==='gdunit4')junit=list(reportDir).find(x=>x.endsWith('.xml')&&fs.readFileSync(x,'utf8').includes('<testcase'));
   cases=junit&&exists(junit)?xmlCases(fs.readFileSync(junit,'utf8')):[];
  }
  const errors=raw.log.split('\n').filter(s=>/SCRIPT ERROR:|^ERROR:/.test(s));
  const skipped=cases.filter(x=>x.skipped).length,failed=cases.filter(x=>!x.skipped&&!x.passed).length;
  const completed=cases.length-skipped;
  const result={framework:fw,passed:completed>0&&!failed&&raw.exit===0&&!errors.length,exit:raw.exit,duration_ms:Math.round(performance.now()-timer),total:cases.length,failed,skipped,completed,cases,errors,log,junit:junit&&exists(junit)?junit:null,dir};
  if(!cases.length)result.error='Runner produced no test cases. See engine.log';
  receipt(path.join(dir,'summary.json'),result);
  return {...result,cases:cases.slice(0,o.limit??80),full_report:result};
 }finally{
  if(!o.keep_stage&&path.dirname(copy)===dir&&path.basename(copy)==='project'&&under(dir,copy))fs.rmSync(copy,{force:true,recursive:true,maxRetries:5,retryDelay:150});
 }
}
