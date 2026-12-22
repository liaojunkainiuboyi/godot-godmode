// Portable opt-in smoke matrix. Only touches disposable projects. Pass any
// number of installed engine paths; otherwise GODOT_BIN/the normal default.
import {fixture,Client,removeFixture,report,stopOwned} from './testkit.mjs';
import {execute} from '../lib/commands.mjs';
import {godot,alive} from '../lib/config.mjs';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const result={ok:false,platform:process.platform,release:os.release(),arch:process.arch,node:process.version,runs:[]};
const engines=process.argv.slice(2);
if(!engines.length)engines.push(godot({}));
for(const engine of engines){
  const row={engine,ok:false,checks:[]};
  result.runs.push(row);
  const proj=fixture(['extends Node','var ticks := 0','var moved := 0','func _ready():',
   '    InputMap.add_action("go")','    var wall := StaticBody2D.new()','    wall.name = "Wall"',
   '    wall.position = Vector2(100,0)','    add_child(wall)','    var s := CollisionShape2D.new()',
   '    s.shape = RectangleShape2D.new()','    wall.add_child(s)','func _physics_process(_delta):','    ticks += 1',
   '    if Input.is_action_pressed("go"):','        moved += 1'].join('\n'));
  const common={project_path:proj,godot:path.resolve(engine),timeout:90000};
  const check=(label,b)=>{assert.ok(b,label);row.checks.push(label);};
  const owned=new Map();
  const mcp=new Client(proj);
  const run=(tool,args={})=>mcp.runtime('lab',tool,{...common,...args});
  const inspect=(op,args)=>run('inspect',{op,...args});
  try{
    await execute('install',common);
    const i=await mcp.init();
    check('MCP resources + tools',!!i.capabilities.resources && (await mcp.request('tools/list')).tools.length===23);
    const advertised=(await mcp.request('tools/list')).tools;
    row.mcp=i.serverInfo;
    row.operations=advertised.reduce((s,t)=>s+(t.inputSchema.properties.op?.enum?.length??1),0);
    const catalog=await mcp.call('project',{...common,op:'catalog'});
    check('3.1 operation catalog',row.mcp.version==='3.1.0'&&row.operations===202&&catalog.options.review.asset_views&&catalog.options.world.observe);
    const doc=await mcp.call('doctor',common);
    row.version=doc.version;
    if(doc.warnings)row.warnings=doc.warnings;
    check('engine + project',doc.enabled&&doc.compatible&&!doc.runtime_autoload);
    const g=await mcp.call('script_check',{...common,file:'res://addons/godot_pipeline/editor_bridge.gd'});
    check('editor parses',g.exit===0&&!g.diagnostics.length);
    const launch=await run('launch',{headless:true,wait:true,max_fps:30,seed:7,start_paused:true});
    if(!launch.reused)owned.set('lab',launch.pid);
    check('headless start',launch.protocol===2&&launch.paused&&launch.ready&&!launch.reused);
    const reused=await run('launch',{headless:true,wait:true});
    check('same instance reused',reused.reused&&reused.pid===launch.pid);
    const snap=await inspect('snapshot',{name:'base'});
    check('checkpoint',snap.properties>=2);
    await run('input',{op:'record_start',injected_only:true});
    await run('input',{action:'go',mode:'press'});
    const s=await run('time',{op:'step',kind:'physics',frames:5,idempotency_key:'s1'});
    const duplicate=await run('time',{op:'step',kind:'physics',frames:5,idempotency_key:'s1'});
    await run('input',{action:'go',mode:'release'});
    const rec=await run('input',{op:'record_stop'});
    check('exact physics & duplicate',s.physics_ticks===5&&duplicate.deduplicated&&rec.ticks===5&&rec.events===2);
    await inspect('restore',{name:'base'});
    const replay=await run('input',{op:'replay',tape:rec.tape});
    const proof=await inspect('assert',{condition:{all:[{prop:'moved',value:5},{prop:'ticks',value:5}]}});
    check('input replay & assertion',proof.matched&&replay.events_played===2);
    const live=await mcp.request('resources/list');
    const uri=live.resources.find(x=>x.uri.endsWith('/runtime/lab/status')).uri;
    const status=JSON.parse((await mcp.request('resources/read',{uri})).contents[0].text);
    check('resource matches live PID',status.pid===launch.pid);
    const hit=await inspect('raycast',{from:[0,0],to:[200,0]});
    check('2D world query',hit.hit&&hit.path==='/root/Main/Wall'&&Math.abs(hit.distance-90)<0.05);
    const s2=await run('time',{op:'step_until',kind:'physics',condition:{prop:'ticks',op:'gte',value:11},frames:10});
    check('conditional physics budget',s2.matched&&s2.frames===6&&s2.paused);
    const scenario=await inspect('test',{steps:[{op:'restore',name:'base'},{op:'replay',tape:rec.tape},
      {op:'assert',condition:{prop:'moved',value:5}}]});
    check('single-call regression',scenario.passed&&scenario.steps.length===3);
    const targets=[{path:'.',props:['ticks','moved']}];
    const side=(group,op,options)=>mcp.call(group,{...common,op,options,instance:'lab'});
    const seen=await side('world','observe',{targets});
    const equal=await side('world','observe',{targets,since:seen.revision});
    check('Coherent read and unchanged revision',seen.values.join(',')==='5,5'&&equal.changed===0&&equal.revision===seen.revision);
    const trace=await side('qa','trace',{targets,frames:3,samples:true});
    check('Three exact ticks and four observations',trace.passed&&trace.paused&&trace.trace.rows.length===4&&trace.summary.final.join(',')==='8,5');
    const delta=await side('world','observe',{targets,since:seen.revision});
    check('Fresh delta after a trace',delta.changed===1&&delta.changes[0].before===5&&delta.changes[0].value===8);
    const mem=await side('review','memory',{samples:1});
    check('Memory sampled on same PID',mem.passed&&mem.snapshot.pid===launch.pid&&mem.snapshot.counts.peak_static_bytes>=mem.snapshot.counts.static_bytes);
    const profile=await inspect('profile',{frames:4});
    check('4 profile frames',profile.frames===4);
    const stop=await run('stop');
    check('shutdown',stop.stopped&&!stop.forced&&!alive(launch.pid));
    row.ok=true;
  }catch(err){
    row.error=err.stack;row.details=err.details;
    const log=path.join(proj,'.godot','godot_pipeline_runtime_lab.log');
    if(fs.existsSync(log))row.log=fs.readFileSync(log,'utf8').slice(-2000);
  }finally{
    await stopOwned(proj,owned);
    await mcp.close();
    removeFixture(proj);
  }
  console.log(JSON.stringify(row));
}
result.ok=result.runs.every(row=>row.ok);
report('matrix-'+process.platform,result);
console.log('GODOT_PIPELINE_MATRIX='+JSON.stringify(result));
if(!result.ok)process.exitCode=1;
