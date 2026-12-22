import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import {Client,report,until,stopOwned} from './testkit.mjs';
import {alive} from '../lib/config.mjs';
import {execute} from '../lib/commands.mjs';
import {managedPaths} from '../lib/managed-config.mjs';

const files={
  "PipelineLab.csproj": "<Project Sdk=\"Godot.NET.Sdk/4.8.0\">\n  <PropertyGroup>\n    <TargetFramework>net10.0</TargetFramework>\n    <EnableDynamicLoading>true</EnableDynamicLoading>\n    <DebugType>portable</DebugType>\n    <Optimize>false</Optimize>\n  </PropertyGroup>\n</Project>",
  "project.godot": "config_version=5\n[application]\nconfig/name=\"PipelineLab\"\nconfig/features=PackedStringArray(\"4.8\", \"C#\", \"GL Compatibility\")\nrun/main_scene=\"res://Main.tscn\"\n\n[dotnet]\nproject/assembly_name=\"PipelineLab\"\n\n[rendering]\nrenderer/rendering_method=\"gl_compatibility\"\n",
  "Main.tscn": "[gd_scene format=3]\n\n[ext_resource type=\"Script\" path=\"res://Main.cs\" id=\"1\"]\n\n[node name=\"Main\" type=\"Node\"]\nscript = ExtResource(\"1\")\n",
  "Main.cs": "using Godot;\npublic partial class Main : Node\n{\n    public int Total { get; set; }\n    public override void _Ready() => GD.Print(\"GP_MANAGED_READY\");\n    public override void _Process(double delta)\n    {\n        int value = 21;\n        Total = Calculate(value);\n        if (Total != 42) GD.Print(\"bad value\");\n    }\n    private static int Calculate(int argument)\n    {\n        int sum = argument + 21;\n        return sum;\n    }\n}\n"
};
const project=fs.mkdtempSync(path.join(os.tmpdir(),'gp-csharp-'));
const feed=path.join(path.dirname(managedPaths.mono),'GodotSharp','Tools','nupkgs');
if(!fs.existsSync(feed))throw Error('Set GODOT_MONO_BIN to the Godot 4.8 .NET executable');
const config='<configuration><packageSources><clear/><add key="Godot" value="'+feed.replaceAll('&','&amp;').replaceAll('"','&quot;')+'"/></packageSources></configuration>';
fs.writeFileSync(path.join(project,'NuGet.Config'),config);
for(const [file,source] of Object.entries(files))fs.writeFileSync(path.join(project,file),source);
const c=new Client(project);
const call=(op,params={})=>c.call('lsp_dap',{language:'csharp',op,timeout:60000,...params});
const focus={file:'Main.cs',line:8,character:19};
const r={ok:false,checks:[]};
const check=(label,ok)=>{assert.ok(ok,label);r.checks.push(label);};
const pids=new Set(),owned=new Map();
const track=res=>{for(const k of ['pid','session_pid','adapter_pid'])if(res[k])pids.add(res[k]);return res;};
try{
  await c.init();
  const built=await call('build');
  check('Godot 4.8 .NET build',built.built);
  const def=track(await call('definition',focus));
  const refs=await call('references',focus);
  r.ignored_empty_frames=refs.ignored_empty_frames;
  r.definition=def.definition;
  r.references=refs.references;
  check('OmniSharp definition + refs',(def.definition.range??def.definition[0].range).start.line===11&&refs.references.length>=2);
  const diag=await call('diagnostics',{file:'Main.cs'});
  check('clean C# diagnostics',Array.isArray(diag.diagnostics)&&diag.diagnostics.every(d=>d.severity!==1));
  const rename=await call('rename',{...focus,new_name:'CountValue'});
  check('semantic rename preview',!rename.applied&&rename.edit_count===2&&fs.readFileSync(path.join(project,'Main.cs'),'utf8')===files['Main.cs']);
  const launched=track(await call('launch',{headless:true,file:'Main.cs',lines:[9],wait:true}));
  check('verified C# breakpoint',launched.stopped.reason==='breakpoint'&&launched.breakpoints.some(b=>b.verified));
  const stack=await call('stack');
  const vars=await call('vars');
  const expression=await call('eval',{expr:'value + 21'});
  const value=vars.scopes.flatMap(s=>s.variables).find(v=>v.name==='value')?.value;
  r.debug={frame:stack.stackFrames[0],value,result:expression.result,steps:[]};
  check('locals + watch expression',value==='21'&&expression.result==='42'&&stack.stackFrames[0].line===9);
  for(const mode of ['into','out','over']){
    const step=await call('step',{mode});
    r.debug.steps.push({mode,name:step.stackFrames[0].name,line:step.stackFrames[0].line,reason:step.stopped.reason});
  }
  check('C# step in/out/over',r.debug.steps[0].name.includes('Calculate')&&r.debug.steps[1].name.includes('_Process'));
  await call('breakpoints',{file:'Main.cs',lines:[]});
  check('C# continue',(await call('continue')).continued);
  const threads=await call('threads');
  check('C# threads',threads.threads.length>0);
  const end=await call('disconnect');
  check('disconnect owned process',end.terminate===true);
  await until(()=>!alive(launched.pid));
  await until(()=>!alive(launched.session_pid));
  await execute('install',{project_path:project});
  const instance='ManagedLab';
  const game=track(await c.runtime(instance,'launch',{language:'csharp',headless:true,max_fps:60,wait:true,timeout:60000}));
  owned.set(instance,game.pid);
  check('Godot .NET live runtime',!game.reused&&game.ready);
  const attached=track(await call('attach',{pid:game.pid,instance,file:'Main.cs',lines:[9],wait:true}));
  const attachedStack=await call('stack');
  check('attach reaches breakpoint',attached.stopped?.reason==='breakpoint'&&attachedStack.stackFrames[0].line===9);
  const result=await call('eval',{expr:'value + 21'});
  check('attached evaluation',result.result==='42');
  await call('breakpoints',{file:'Main.cs',lines:[]});
  await call('continue');
  const paused=await call('pause');
  check('pause running .NET process',!!paused.stopped);
  await call('continue');
  const detached=await call('disconnect');
  await until(()=>!alive(attached.session_pid));
  const status=await c.runtime(instance,'inspect',{op:'status'});
  check('detach keeps game running',detached.terminate===false&&alive(game.pid)&&status.ready&&status.pid===game.pid);
  r.attached={line:attachedStack.stackFrames[0].line,result:result.result,paused:paused.stopped.reason,detached:!detached.terminate};
  await stopOwned(project,owned);owned.clear();
  const applied=await call('rename',{...focus,new_name:'CountValue',apply:true});
  check('managed rename applied and backed up',applied.applied&&
    fs.readFileSync(path.join(project,'Main.cs'),'utf8').match(/CountValue/g)?.length===2&&
    fs.readFileSync(path.join(applied.backup,'Main.cs'),'utf8')===files['Main.cs']);
  check('renamed C# compiles',(await call('build',{no_restore:true})).built);
  r.ok=true;
}catch(e){r.error=e.stack;r.details=e.details;process.exitCode=1;}
finally{
  try{track(await call('disconnect'));}catch{}
  try{track(await call('shutdown'));}catch{}
  await stopOwned(project,owned);
  await c.close();
  try{await until(()=>![...pids].some(alive),10000);}catch{}
  r.pids=[...pids];r.process_cleanup=r.pids.every(pid=>!alive(pid));
  if(r.process_cleanup&&path.dirname(project)===path.resolve(os.tmpdir())&&path.basename(project).startsWith('gp-csharp-'))
    fs.rmSync(project,{recursive:true,maxRetries:10,retryDelay:200});
  r.cleaned=r.process_cleanup&&!fs.existsSync(project);
  r.ok&&=r.cleaned;
  report('managed',r);console.log(JSON.stringify(r));if(!r.ok)process.exitCode=1;
}
