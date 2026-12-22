import fs from 'node:fs';
import path from 'node:path';
import {godot,invalid,fault,projectFile,read} from '../config.mjs';
import {checkCancelled} from '../requests.mjs';
import {importEnv} from '../import-env.mjs';
import {list,unique,resource,cloneProject,nint,exec,sha,hash,receipt} from './util.mjs';
import {destination} from './review.mjs';

// Godot 3 -> 4. The built-in converter may skip files and still exit zero.
// Compare content on disk and run a separate import and parser pass.
const convertible=/\.(gd|gdshader|shader|tscn|tres|godot|cs|csproj|sln|cfg|gdns|gdextension)$/i;
const version=p=>Number(/^config_version\s*=\s*(\d+)/m.exec(read(projectFile(p)))?.[1]);
function inventory(p){
 const entries=list(p.project_path,{project:true}).filter(x=>convertible.test(x)).map(f=>({path:resource(p,f),bytes:fs.statSync(f).size,sha256:sha(f)}));
 return {entries,sha256:hash(JSON.stringify(entries))};
}
function changed(a,b){
 const earlier=new Map(a.entries.map(f=>[f.path,f.sha256])),later=new Map(b.entries.map(f=>[f.path,f.sha256]));
 const rows=[];
 for(const file of new Set([...earlier.keys(),...later.keys()])){
  const before=earlier.get(file),after=later.get(file);
  if(before!==after)rows.push({file,action:!after?'removed':!before?'added':'changed',before,after});
 }
 return rows;
}
const risks=[
 [/\bget_tree\s*\(\s*\)\s*\.\s*idle_frame\b/,'SceneTree.process_frame'],
 [/\bget_tree\s*\(\s*\)\s*\.\s*change_scene\s*\(/,'SceneTree.change_scene_to_file'],
 [/\bOS\.(get_ticks_msec|get_ticks_usec|get_unix_time)\s*\(/,'Time singleton'],
 [/\b(?:KinematicBody2D|KinematicBody3D|KinematicBody)\b/,'CharacterBody2D or CharacterBody3D'],
 [/\b(?:yield|instance)\s*\(/,'await or PackedScene.instantiate'],
 [/\bmove_and_slide\s*\(\s*[^)\s]/,'Review CharacterBody velocity and new move_and_slide signature'],
 [/\b(?:File|Directory)\.new\s*\(/,'FileAccess or DirAccess']
];
function scan(p,files){
 const concerns=[];
 for(const f of files){
  if(!f.path.endsWith('.gd')||f.bytes>8*1024*1024)continue;
  const lines=read(path.join(p.project_path,f.path.slice(6))).split(/\r?\n/);
  for(const [index,line] of lines.entries()){
   const code=line.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|#.*/g,' ');
   for(const [re,check] of risks)if(re.test(code))concerns.push({file:f.path,line:index+1,check});
   if(concerns.length>=1000)return concerns;
  }
 }
 return concerns;
}
export async function migrate(ctx){
 const {p,o}=ctx;
 if(Object.keys(o).some(k=>!['dir','apply','expected','limit','check_limit'].includes(k)))invalid('Expected dir, apply, expected, limit, check_limit');
 if(!o.dir||version(p)!==4)invalid('Provide dir and a Godot 3 project (config_version=4). No conversion is done in place.');
 const checkLimit=nint(o.check_limit??20,1,250),limit=nint(o.limit??30,1,200);
 const source=inventory(p);
 if(o.expected!==undefined&&o.expected!==source.sha256)throw fault('CONFLICT','Source inventory has changed. Preview again.');
 const engine=godot(p),dir=unique(destination(ctx),'migration'),copy=cloneProject(p,path.join(dir,'project'));
 if(inventory(copy).sha256!==source.sha256)throw fault('CONFLICT','The copy changed during preparation');
 const result={dir,project:copy.project_path,source_sha256:source.sha256,input_files:source.entries.length,applied_to_copy:false,
  scope:'Built-in Godot converter on a standalone copy. Static warnings require human review. No gameplay or C# build is implied.'};
 const run=async (label,args)=>{
  checkCancelled();
  const proc=await exec(engine,['--headless','--path',copy.project_path,...args],{cwd:copy.project_path,timeout:p.timeout,env:importEnv(engine),limit:4*1024*1024});
  const output=proc.log.replace(/((?:password|secret|token|credential)[^=\n]{0,16}=)[^\n]*/gi,'$1<redacted>');
  const diagnostics=output.split(/\r?\n/).filter(x=>/^\s*(?:ERROR|SCRIPT ERROR|SHADER ERROR):|Parse Error:/.test(x));
  const log=path.join(dir,label+'.log');fs.writeFileSync(log,output);
  return {exit:proc.exit,log,clean:proc.exit===0&&!diagnostics.length,diagnostic_count:diagnostics.length,diagnostics:diagnostics.slice(0,12)};
 };
 result.preview=await run('preview',['--validate-conversion-3to4']);
 const previewLog=read(result.preview.log);
 result.preview.mentions=(previewLog.match(/Line\s*\(\d+\)/ig)??[]).length;
 if(inventory(copy).sha256!==source.sha256)throw fault('CONFLICT','Validation unexpectedly altered the copy',{dir});
 const changedFiles=[],warnings=[],checks=[];
 if(o.apply){
  result.convert=await run('convert',['--convert-3to4']);
  result.config_version=version(copy);
  result.applied_to_copy=result.convert.exit===0&&result.config_version===5;
  const now=inventory(copy);
  changedFiles.push(...changed(source,now));
  warnings.push(...scan(copy,now.entries));
  const gd=now.entries.filter(f=>f.path.endsWith('.gd'));
  result.total_scripts=gd.length;
  result.csharp_unchecked=now.entries.filter(f=>f.path.endsWith('.cs')).length;
  if(result.applied_to_copy){
   result.import=await run('import',['--import']);
   for(const row of gd.slice(0,checkLimit)){
    const data=await run('script-'+checks.length,['--check-only','--script',row.path]);
    checks.push({file:row.path,...data});
   }
  }
  result.unchecked_scripts=gd.length-checks.length;
 }
 result.source_unchanged=inventory(p).sha256===source.sha256;
 result.passed=Boolean(result.source_unchanged&&result.preview.clean&&(!o.apply||
  result.convert.clean&&result.applied_to_copy&&result.import?.clean&&!result.unchecked_scripts&&!result.csharp_unchecked&&checks.every(q=>q.clean)&&!warnings.length));
 result.change_count=changedFiles.length;result.concerns=warnings.length;result.checked=checks.length;
 const full={...result,changes:changedFiles,warnings,checks};
 result.manifest=receipt(path.join(dir,'migration.json'),full);
 return {...result,changes:changedFiles.slice(0,limit),warnings:warnings.slice(0,limit),checks:checks.slice(0,limit),full_report:full};
}
