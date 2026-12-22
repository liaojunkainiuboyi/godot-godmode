import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {fixture,removeFixture,Client,report,until,out} from './testkit.mjs';
import {sha} from '../lib/studio/util.mjs';
import {endpoint,alive} from '../lib/config.mjs';
import assert from 'node:assert/strict';
const dir=fixture('extends Node\nvar value : int = 31\n',[
 '[node name="Tiles" type="TileMapLayer" parent="."]',
 '[node name="Animations" type="AnimationPlayer" parent="."]',
 '[node name="Marker" type="Node3D" parent="."]',''
].join('\n'));
const script=path.join(dir,'main.gd'),scene=path.join(dir,'main.tscn');
const hash=sha(script);
fs.mkdirSync(out,{recursive:true});
fs.mkdirSync(path.join(dir,'mcp_tools'));
const module=path.join(dir,'mcp_tools','clinic.gd');
fs.writeFileSync(module,[
 'extends RefCounted','## @mcp_tool Check the room and return its label',
 'static func room_label(room: String, beds: int, free: bool) -> Dictionary:',
 '\treturn {"label":room, "count":beds, "free":free}',''].join('\n'));
const original=process.env.GP_EXTENSION_PROJECT;
process.env.GP_EXTENSION_PROJECT=dir;
const c=new Client(dir);
if(original)process.env.GP_EXTENSION_PROJECT=original;else delete process.env.GP_EXTENSION_PROJECT;
const result={ok:false,checks:[]};
const check=(name,v)=>{assert(v,name);result.checks.push(name)};
const op=(group,name,options={},error)=>c.call(group,{op:name,options,timeout:80000},error);
const wk=(name,o={},error)=>op('workshop',name,o,error);
const project=(name,o={},error)=>op('project',name,o,error);
const editor=(op,args={})=>c.call('editor_launch_or_status',{op,...args,timeout:90000});
const mutate=(op,args={},err)=>c.call('editor_mutate_node',{op,...args},err);
const inspect=code=>c.call('editor_eval',{code:'return '+code});
let pid;
try{
 const i=await c.init();
 const tools=await c.request('tools/list');
 const custom=tools.tools.filter(x=>x.name.startsWith('godot_custom_'));
 check('opt-in native tool listing',i.serverInfo.version==='3.1.0'&&custom.length===1&&custom[0].inputSchema.properties.beds.type==='integer');
 const install=await project('bridge',{action:'install',apply:true});
 check('journaled addon installation',install.applied&&install.after.enabled);
 const status=await project('bridge');
 check('installed file comparison',status.current&&!status.modified.length);
 await project('bridge',{action:'remove',expected:'stale',apply:true},'CONFLICT');
 const recipe=await project('recipe',{name:'body3d',path:'res://test_body.tscn',apply:true});
 check('recipe saved',recipe.applied&&recipe.verified.length===1);
 await project('recipe',{name:'body2d',path:'res://test_2d.tscn',apply:true});
 const sockets=[net.createServer().listen(0,'127.0.0.1'),net.createServer().listen(0,'127.0.0.1')];
 await Promise.all(sockets.map(s=>s.listening?null:once(s,'listening')));
 const [lsp_port,dap_port]=sockets.map(s=>s.address().port);
 await Promise.all(sockets.map(s=>new Promise(resolve=>s.close(resolve))));
 const launch=await editor('launch',{wait:true,lsp_port,dap_port});
 if(!launch.reused)pid=launch.pid;
 check('fresh editor',pid&&launch.ready);
 const nested=await c.call('editor_eval',{code:'var n := 0\nfor i in 3:\n  if i > 0:\n    n += i\n    await wait_frames(1)\nreturn n'});
 check('editor eval supports nested two-space async blocks',nested.value===3);
 const before=sha(scene);
 const extension=(await project('extensions')).entries[0];
 const args={room:'输液室',beds:4,free:true};
 const request=inputs=>c.request('tools/call',{name:custom[0].name,arguments:inputs}).then(r=>r.structuredContent);
 const value=await request(args);
 check('typed invocation',value.ok&&value.value.label===args.room&&value.value.count===4&&value.value.free);
 check('argument validation',(await request({...args,beds:'invalid'})).errorCode==='INVALID_ARGUMENT');
 const preview=await wk('invoke',{name:extension.name,input:args});
 check('extension preview',!preview.applied&&preview.extension.sha256===extension.sha256);
 fs.appendFileSync(module,'\n# external change\n');
 check('extension digest changed',(await request(args)).errorCode==='CONFLICT');
 const sceneState=await wk('state');
 check('editor state',sceneState.open_scenes.includes('res://main.tscn'));
 const dialogs=await wk('dialogs');
 check('dialog list',Array.isArray(dialogs.dialogs));
 const options={name:'body3d',params:{size:.5,dynamic:false},node_name:'Probe',pos:[1,2,3]};
 const previewRecipe=await wk('recipe',options);
 check('recipe preview',!previewRecipe.applied&&previewRecipe.nodes>=3);
 const inserted=await wk('recipe',{...options,apply:true});
 check('undoable recipe',inserted.undoable&&inserted.applied&&(await inspect('scene.get_node("Probe").position.y')).value===2);
 await mutate('undo');
 check('recipe undo',!(await inspect('scene.has_node("Probe")')).value);
 await mutate('redo');
 check('recipe redo with ownership',(await inspect('scene.get_node("Probe").get_child(0).owner == scene')).value);
 const linked=await wk('instance',{file:'res://test_body.tscn',node_name:'Linked',apply:true});
 check('linked instance',linked.linked&&linked.undoable&&(await inspect('scene.get_node("Linked").scene_file_path')).value==='res://test_body.tscn');
 await wk('batch',{apply:true,steps:[{op:'create',name:'Group'},{op:'set',path:'bad',prop:'visible',value:true}]},'INVALID_ARGUMENT');
 check('invalid batch leaves no partial node',!(await inspect('scene.has_node("Group")')).value);
 const steps=[{op:'create',name:'Group'},{op:'create',parent:'Group',name:'Bed'},{op:'set',path:'Group/Bed',prop:'position',value:[3,0,2]},{op:'set',path:'Probe',prop:'visible',value:false}];
 const batch=await wk('batch',{steps,apply:true});
 check('atomic scene batch',batch.operations===4&&batch.undoable&&(await inspect('scene.get_node("Group/Bed").position.x')).value===3);
 const selected=await wk('select',{paths:['Group/Bed','Linked']});
 check('editor selection',selected.count===2&&(await wk('state')).selected.length===2);
 await mutate('undo');
 check('single undo for full batch',(await inspect('not scene.has_node("Group") and scene.get_node("Probe").visible')).value);
 await mutate('undo');await mutate('undo');
 check('original scene',!(await inspect('scene.has_node("Linked") or scene.has_node("Probe")')).value&&sha(scene)===before);
 const multi=[{op:'create',name:'Waypoints',type:'Node3D'},
  ...Array.from({length:256},(_,i)=>({op:'create',parent:'Waypoints',name:'Point'+i,type:'Marker3D'}))];
 const waypointCount=async()=>(await inspect('scene.get_node("Waypoints").get_child_count() if scene.has_node("Waypoints") else 0')).value;
 await wk('batch',{steps:[...multi,{op:'set',path:'Missing',prop:'visible',value:true}],apply:true},'INVALID_ARGUMENT');
 check('invalid 258th edit leaves no partial nodes',await waypointCount()===0);
 const fullBatch=await wk('batch',{steps:multi,apply:true});
 check('257 nodes in one editor operation',fullBatch.undoable&&fullBatch.operations===multi.length&&await waypointCount()===256);
 await mutate('undo');
 check('257 nodes removed by one undo',await waypointCount()===0);
 await mutate('redo');
 check('all 256 child owners restored',await waypointCount()===256&&
  (await inspect('scene.get_node("Waypoints").get_children().all(func(n): return n.owner == scene)')).value===true);
 await mutate('undo');
 check('stress batch leaves the saved scene intact',await waypointCount()===0&&sha(scene)===before);
 const scatter={op:'scatter',file:'res://test_body.tscn',prefix:'Cart',parent:'Ward',count:16,seed:217,origin:[4,.01,7],size:[9,10],turn:45,spacing:1.25,exclude:[[3,2,2,10]]};
 const place=[{op:'create',type:'Node3D',name:'Ward'},scatter,{op:'scatter',file:'res://test_2d.tscn',count:6,origin:[2,2],size:[7,7],prefix:'Icon',seed:4}];
 const draw=await wk('batch',{steps:place});
 const where=draw.placements.slice(0,16).map(x=>x.location);
 check('seeded placements respect gap and exclusion',!draw.applied&&draw.placements.length===22&&where.every(([x,y,z],i)=>x>=-.5&&x<=8.5&&z>=2&&z<=12&&(x<3||x>=5)&&where.slice(0,i).every(([u,v,w])=>Math.hypot(x-u,z-w)>=1.25)));
 for(const change of [{size:[.1,.1]},{origin:[4,7]},{count:257},{file:'res://main.tscn'},{spacing:-1},{seed:.123},{turn:182},{origin:[0,null,5]}])
  await wk('batch',{steps:[place[0],{...scatter,...change}],apply:true},'INVALID_ARGUMENT');
 await wk('batch',{steps:place.concat(place[2]),apply:true},'INVALID_ARGUMENT');
 check('impossible or conflicting placements are atomic',!(await inspect('scene.has_node("Ward") or scene.has_node("Icon_001")')).value);
 const placed=await wk('batch',{steps:place,apply:true});
 check('preview equals committed 2D and 3D placements',placed.undoable&&JSON.stringify(draw.placements)===JSON.stringify(placed.placements));
 const linkedCheck=async()=>(await inspect('scene.get_node("Ward").get_child_count()==16 and scene.get_node("Ward").get_children().all(func(n): return n.owner==scene and n.scene_file_path=="res://test_body.tscn") and scene.get_node("Icon_006") is Node2D and scene.get_node("Icon_006").owner==scene')).value;
 check('linked 3D and 2D scene ownership',await linkedCheck());
 await mutate('undo');
 check('one undo removes both sets',!(await inspect('scene.has_node("Ward") or scene.has_node("Icon_006")')).value);
 await mutate('redo');
 check('redo preserves scene links',await linkedCheck());
 await mutate('undo');
 const controls=[{op:'create',type:'Control',name:'Orders'},{op:'create',type:'Button',parent:'Orders',name:'Check'}];
 await wk('batch',{steps:controls,apply:true});
 const uiState=async()=>(await c.call('editor_eval',{code:[
 'var b=scene.get_node("Orders/Check")',
 'return [b.anchor_left,b.anchor_top,b.anchor_right,b.anchor_bottom,b.offset_left,b.offset_top,b.offset_right,b.offset_bottom,b.get_theme_color("font_color").to_html(),b.get_theme_font_size("font_size"),b.has_theme_stylebox_override("normal"),b.has_theme_color_override("font_color"),b.get("layout_mode")]'
 ].join('\n')})).value;
 const plain=await uiState();
 const style={op:'layout',path:'Orders/Check',anchors:[0,0,1,1],offsets:[14,12,-14,-12],colors:{font_color:'#aacfdd'},font_sizes:{font_size:23},styles:{normal:{color:'#14476a',border:2,border_color:'#bcd1ee',radius:8}}};
 for(const change of [{anchors:[0,.4,0,.2]},{colors:{font_color:'gg'}},{colors:{bogus:'99ffff'}},{styles:{normal:{color:'#ffffff',radius:-3}}},{font_sizes:{font_size:0}}])
  await wk('batch',{steps:[style,{...style,...change}],apply:true},'INVALID_ARGUMENT');
 await wk('batch',{steps:[style]});
 check('invalid and preview layouts leave control unchanged',JSON.stringify(plain)===JSON.stringify(await uiState()));
 await wk('batch',{steps:[style],apply:true});
 const styled=await uiState();
 check('anchors, font and flat style overrides',JSON.stringify(styled.slice(0,12))===JSON.stringify([0,0,1,1,14,12,-14,-12,'aacfddff',23,true,true])&&
  (await inspect('scene.get_node("Orders/Check").get_theme_stylebox("normal").corner_radius_top_left==8')).value);
 const persisted=(await c.call('editor_eval',{code:[
  'var packed=PackedScene.new()','if packed.pack(scene)!=OK: return false','var reloaded=packed.instantiate()',
  'var b=reloaded.get_node("Orders/Check")',
  'var valid=b.anchor_right==1.0 and b.offset_right==-14 and b.get_theme_color("font_color").to_html()=="aacfddff" and b.get_theme_stylebox("normal").corner_radius_top_left==8 and b.get_theme_font_size("font_size")==23',
  'reloaded.free()','return valid'
 ].join('\n')})).value;
 check('packed scene reload keeps layout and style',persisted);
 await mutate('undo');
 check('layout undo exactly restores control',JSON.stringify(await uiState())===JSON.stringify(plain));
 await mutate('redo');
 check('layout redo exactly restores overrides',JSON.stringify(await uiState())===JSON.stringify(styled));
 await wk('batch',{steps:[{op:'layout',path:'Orders/Check',styles:{normal:null},colors:{font_color:null}}],apply:true});
 check('clear individual overrides',!(await uiState())[10]&&!(await uiState())[11]);
 await mutate('undo');
 check('undo clearing preserves previous style',JSON.stringify(await uiState())===JSON.stringify(styled));
 await mutate('undo');await mutate('undo');
 check('UI and instancing tests leave the scene intact',!(await inspect('scene.has_node("Orders")')).value&&sha(scene)===before);
 const setup=await c.call('editor_eval',{code:[
  'var layer = scene.get_node("Tiles")','var atlas := TileSetAtlasSource.new()',
  'var t := GradientTexture2D.new()','t.gradient = Gradient.new()','t.width = 32','t.height = 32','atlas.texture = t',
  'atlas.texture_region_size = Vector2i(16, 16)','atlas.create_tile(Vector2i.ZERO)',
  'layer.tile_set = TileSet.new()','layer.tile_set.add_source(atlas,7)','return layer.tile_set.get_source_count()'].join('\n')});
 check('editable atlas available',setup.value===1);
 const pen={path:'Tiles',cells:[{pos:[-2,4],source:7,atlas:[0,0]},{pos:[-1,4],source:7,atlas:[0,0]}]};
 const cells=async()=>(await inspect('scene.get_node("Tiles").get_used_cells().size()')).value;
 await wk('paint',{...pen,apply:true,cells:[pen.cells[0],{pos:[0,4],source:7,atlas:[1,0]}]},'INVALID_ARGUMENT');
 check('tile validation is atomic',(await wk('paint',pen)).changed===2&&await cells()===0);
 const painted=await wk('paint',{...pen,apply:true});
 check('two live cells',painted.applied&&await cells()===2);
 await wk('paint',{path:'Tiles',cells:[{pos:[-1,4],erase:true}],apply:true});
 check('one live erase',await cells()===1);
 await mutate('undo');check('erase undo',await cells()===2);
 await mutate('undo');check('paint undo',await cells()===0);
 const animation={path:'Animations',name:'Walk',length:2,tracks:[{path:'Marker:position:x',keys:[{time:0,value:1},{time:1,value:2},{time:2,value:4}]}]};
 check('animation preview',!(await wk('animation',animation)).applied);
 await wk('animation',{...animation,apply:true,tracks:[{path:'Missing:position:x',keys:[{time:1,value:1}]}]},'INVALID_ARGUMENT');
 const anim=await wk('animation',{...animation,apply:true});
 const readKey=async()=>(await inspect('scene.get_node("Animations").get_animation("Walk").track_get_key_value(0,1)')).value;
 check('new clip and keys',anim.keys===3&&anim.applied&&await readKey()===2);
 animation.tracks[0].keys[1].value=3;
 await wk('animation',{...animation,apply:true,replace:true});
 check('replacement isolated',await readKey()===3);
 await mutate('undo');check('original clip restored',await readKey()===2);
 await mutate('undo');check('empty library restored',!(await inspect('scene.get_node("Animations").has_animation("Walk")')).value);
 await wk('script',{path:'res://main.gd',line:1});
 const code=await until(async()=>{const x=await wk('code');return x.active&&x.path==='res://main.gd'&&x});
 check('script tabs and caret',code.scripts.length>=1&&code.carets===1);
 const change={action:'insert',path:code.path,line:code.line,column:code.column,expected:code.hash,text:'# check\n',apply:true};
 await wk('code',{...change,expected:'stale'},'INVALID_ARGUMENT');
 const edit=await wk('code',change);
 check('hash checked editor buffer edit',edit.applied&&edit.new_hash!==code.hash);
 const scriptUndo=await c.call('editor_eval',{code:'editor.get_script_editor().get_current_editor().get_base_editor().undo()\nreturn true'});
 await delay(120);
 check('text undo',scriptUndo.value&&(await wk('code')).hash===code.hash&&sha(script)===hash);
 await wk('state',{activity_limit:-1},'INVALID_ARGUMENT');
 const info=(await wk('state',{activity_limit:42})).activity;
 result.activity=info;
 check('editor activity, safe operation names and results',info.enabled&&info.capacity===512&&info.errors>0&&info.count>=20&&
    info.records.some(x=>x.op==='editor.eval')&&info.records.some(x=>!x.ok)&&info.records.length<=42&&
    info.records.every(x=>Object.keys(x).sort().join()===['sequence','time','channel','op','ok','elapsed_ms'].sort().join()&&x.elapsed_ms>=0)
    &&!JSON.stringify(info).includes('输液室')&&!JSON.stringify(info).includes('main.gd'));
 const shot=path.join(out,'activity-panel.png');
 const visible=(await c.call('editor_eval',{code:[
  'var v = bridge.server.activity',
  'if v.mode == "dock":','    v.get_parent().call("make_visible")',
  'else:','    bridge.call("make_bottom_panel_item_visible",v)',
  'await wait_frames(10)','v.refresh()','await wait_frames(6)',
  'var rect = Rect2i(v.get_global_rect())','var image = v.get_viewport().get_texture().get_image()',
  'if not v.is_visible_in_tree() or not image or rect.size.x < 230 or rect.size.y < 85:',
  '    return {"visible":false,"size":str(rect.size)}',
  'var err = image.get_region(rect).save_png('+JSON.stringify(shot.replaceAll('\\','/'))+')',
  'v._filter.select(1)','v.refresh()','var errors = v._table.get_root().get_child_count()',
  'v._filter.select(0)','v._query.text = "editor.eval"','v.refresh()',
  'var found = v._table.get_root().get_child_count()',
  'v._query.text = ""','v.refresh()',
  'return {"visible":true,"width":rect.size.x,"height":rect.size.y,"errors":errors,"found":found,"saved":err==OK}'
 ].join('\n')})).value;
 result.panel=visible;
 check('rendered editor panel and working filters',visible.visible&&visible.saved&&visible.found>0&&visible.errors>0&&fs.statSync(shot).size>2000);
 const safe=(await c.call('editor_eval',{code:[
  'var v = bridge.server.activity','v.clear_rows()',
  'for i in 540:','    v.record("unlisted-sensitive-method",false,false,i*1000)',
  'var saved = v.snapshot(530)','v.clear_rows()',
  'return [saved.count,saved.records.size(),saved.records[0].op,saved.records[0].elapsed_ms,saved.records[-1].elapsed_ms,v.snapshot().count]'
 ].join('\n')})).value;
 check('activity buffer cap, redaction, newest first and clear',safe.join()=== '512,512,other,539,28,0');
 const q=await editor('quit');
 check('clean exit',!q.forced&&!alive(pid));pid=null;
 const state=await project('bridge');
 const removal=await project('bridge',{action:'remove',expected:state.digest,apply:true});
 check('journaled removal',removal.applied&&!removal.after.installed&&!removal.after.enabled);
 const restored=await project('rollback',{id:removal.transaction.id,apply:true});
 check('restore bridge',restored.applied&&(await project('bridge')).current);
 result.ok=true;
}catch(e){result.error=e.stack;result.details=e.details;console.error(e,e.details);process.exitCode=1}
finally{
 if(pid&&endpoint({project_path:dir},'editor')?.pid===pid)await editor('quit').catch(e=>console.error(e.message));
 await c.close();
 if(!pid||!alive(pid))removeFixture(dir);else result.fixture=dir;
 report('workshop',result);
 console.log('Workshop',result.ok,result.checks.length,result.checks.at(-1));
}
