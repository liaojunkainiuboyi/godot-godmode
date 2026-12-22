import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {Client,fixture,report,removeFixture,stopOwned} from './testkit.mjs';
import {install} from '../lib/config.mjs';
const project=fixture(`extends Node
var changes:=0
var clicked:=0
var blocked:=0
var block_presses:=0
var pending:=false
func _ready():
	$Name.text_changed.connect(func(_text):changes+=1)
	$Save.pressed.connect(func():
		clicked+=1
		pending=true
	)
	$Blocked.pressed.connect(func():blocked+=1)
	$Panel.gui_input.connect(func(e):
		if e is InputEventMouseButton and e.pressed:block_presses+=1
	)
func _process(_dt):
	if pending:
		pending=false
		$Result.text="Saved "+$Name.text
`,`
[node name="Name" type="LineEdit" parent="."]
offset_left = 10.0
offset_top = 10.0
offset_right = 170.0
offset_bottom = 46.0
text = "Before"
max_length = 16
placeholder_text = "Patient"
focus_next = NodePath("../Save")

[node name="Save" type="Button" parent="."]
offset_left = 182.0
offset_top = 10.0
offset_right = 290.0
offset_bottom = 46.0
text = "Save"
focus_previous = NodePath("../Name")

[node name="Result" type="Label" parent="."]
offset_left = 10.0
offset_top = 50.0
offset_right = 200.0
offset_bottom = 80.0
text = "Pending"

[node name="Volume" type="HSlider" parent="."]
offset_left = 10.0
offset_top = 87.0
offset_right = 210.0
offset_bottom = 122.0
value = 10.0
step = 1.0
tooltip_text = "Volume"

[node name="Tiny" type="TextureButton" parent="."]
offset_left = 320.0
offset_top = 10.0
offset_right = 330.0
offset_bottom = 20.0
focus_mode = 0

[node name="Blocked" type="Button" parent="."]
offset_left = 10.0
offset_top = 130.0
offset_right = 110.0
offset_bottom = 170.0
text = "Conflict"

[node name="Offscreen" type="Button" parent="."]
offset_left = 900.0
offset_top = 300.0
offset_right = 1000.0
offset_bottom = 340.0
text = "Conflict"

[node name="Panel" type="Panel" parent="."]
offset_left = 8.0
offset_top = 130.0
offset_right = 120.0
offset_bottom = 175.0
mouse_filter = 0

[node name="Secret" type="LineEdit" parent="."]
offset_left = 12.0
offset_top = 185.0
offset_right = 170.0
offset_bottom = 220.0
secret = true
text = "UI_FAKE_SECRET"

[node name="Hidden" type="Button" parent="."]
visible = false

[node name="Disabled" type="Button" parent="."]
offset_left = 187.0
offset_top = 185.0
offset_right = 288.0
offset_bottom = 220.0
disabled = true
text = "Inactive"

[node name="Clip" type="Control" parent="."]
clip_contents = true
offset_left = 290.0
offset_top = 90.0
offset_right = 350.0
offset_bottom = 150.0

[node name="Child" type="Button" parent="Clip"]
offset_left = 10.0
offset_top = 5.0
offset_right = 100.0
offset_bottom = 45.0
text = "Cut"
`);
const config=path.join(project,'project.godot');
fs.writeFileSync(config,fs.readFileSync(config,'utf8').replace('[display]','[display]\nwindow/stretch/mode="canvas_items"'));
const c=new Client(project),owned=new Map(),id='controls',r={ok:false,checks:[]};
const call=(tool,args={},code)=>c.runtime(id,tool,{...args,timeout:15000},code);
const ui=(steps,code,extra={})=>c.call('qa',{op:'ui',instance:id,options:{steps},...extra},code);
const audit=(options={})=>c.call('world',{instance:id,op:'ui_audit',options});
const expect=(target,is,wait_ms=0)=>({op:'expect',target,is,wait_ms});
const focus=target=>({op:'focus',target});
const click=target=>({op:'click',target});
const state=async()=> (await c.call('world',{instance:id,op:'observe',options:{targets:[{path:'.',props:['changes','clicked','blocked','block_presses']}]}})).values;
const check=(label,b)=>{assert(b,label);r.checks.push(label)};
try{
 install({project_path:project});r.server=(await c.init()).serverInfo;r.version=(await c.call('doctor')).version;
 const launch=await call('launch',{headless:true,wait:true,max_fps:100});assert(!launch.reused);owned.set(id,launch.pid);
 const before=await audit();r.issues=before.issues;
 const row=name=>before.controls.find(c=>c.name===name);
 check('focus chain points from line edit to button',row('Name').next==='/root/Main/Save'&&row('Save').previous==='/root/Main/Name');
 check('small unnamed and unreachable control',row('Tiny').issues.includes('SMALL')&&row('Tiny').issues.includes('NO_TAB')&&row('Tiny').issues.includes('NO_LABEL'));
 check('viewport and ancestor clipping',row('Child').issues.includes('CLIPPED')&&row('Offscreen').issues.includes('OUTSIDE'));
 const hidden=await audit({include_hidden:true}),limited=await audit({limit:2});
 check('visibility, explicit truncation and selectors',!row('Hidden')&&hidden.total===before.total+1&&limited.truncated&&limited.controls.length===2);
 const uiTree=await call('ui',{op:'ui_tree'});
 check('secret fields redacted in both readouts',![before,uiTree].some(v=>JSON.stringify(v).includes('UI_FAKE_SECRET')));
 await ui([click('Save'),{op:'key',target:'Name',key:'Invalid'}],'INVALID_ARGUMENT');
 check('malformed later step blocks earlier action',(await state())[1]===0);
 const early=await ui([click({text:'Conflict'}),click('Save')]);
 check('ambiguous match stops without fallback',!early.passed&&early.failed_index===0&&early.steps.length===1&&early.steps[0].reason==='AMBIGUOUS');
 const blocked=await ui([click('Blocked')]);r.blocked=blocked;
 check('occluding panel blocks pointer before press',!blocked.passed&&blocked.steps[0].reason==='BLOCKED'&&blocked.steps[0].hovered==='/root/Main/Panel'&&(await state()).slice(2).every(n=>n===0));
 for(const name of ['Disabled','Hidden','Offscreen'])assert(!(await ui([click(name)])).passed);
 check('disabled invisible and out-of-frame rejected',true);
 const edit=await ui([focus({label:'Patient'}),{op:'type',target:'Name',replace:true,text:'房间 101'},expect('Name',{text:'房间 101',focused:true,editable:true}),
  {op:'key',target:'Name',key:'Tab'},expect('Save',{focused:true},400),{op:'key',target:'Save',key:'Tab',shift:true},expect('Name',{focused:true},400)]);
 r.edit=edit;r.afterEdit=await state();
 check('Unicode insertion and forward/reverse focus navigation',edit.passed&&r.afterEdit[0]>=1);
 const saved=await ui([click({class:'Button',text:'Save'}),expect('Result',{text:'Saved 房间 101'},500),expect('Unknown',{exists:false})]);r.saved=saved;
 check('actual button delivery and delayed result condition',saved.passed&&(await state())[1]===1&&saved.steps[0].observed.up);
 const drag=await ui([{op:'drag',target:'Volume',from:[.13,.5],to:[.85,.5],segments:10}]);r.drag=drag;
 const level=(await audit({root:'Volume'})).controls[0].value;r.volume=level;
 check('HSlider responds to actual held drag events',drag.passed&&level>75&&level<100&&drag.steps[0].observed.motions===10);
 const base=await ui([expect('Volume',{value:level})]);check('range verification',base.passed);
 const rejected=await ui([focus('Name'),{op:'type',target:'Name',text:'This text is too long for this control',replace:true}]);
 check('field character limit cannot silently pass',!rejected.passed&&rejected.steps[1].reason==='REJECTED_TEXT'&&rejected.steps[1].actual_length===16);
 const secret=await ui([focus('Secret'),{op:'type',target:'Secret',text:'no'}]);
 check('password typing rejected',!secret.passed&&secret.steps.at(-1).reason==='SECRET');
 const bad=await ui([expect('Name',{text:'impossible'},55),click('Save')]);
 check('incorrect value returns mismatch and skips later write',!bad.passed&&bad.steps[0].reason==='MISMATCH'&&(await state())[1]===1);
 await ui([expect('Name',{text:'wrong'},2500)],'TIMEOUT',{timeout:220});
 const fresh=await ui([focus('Name')]);check('input state released after cancellation',fresh.passed);
 r.ok=true;
}catch(e){r.error=e.stack;r.details=e.details;r.project=project;process.exitCode=1}
finally{await stopOwned(project,owned);await c.close();report('ui',r);if(r.ok)removeFixture(project);console.log(JSON.stringify({...r,edit:r.edit?.steps.at(-1),saved:r.saved?.steps.at(-1)}))}
