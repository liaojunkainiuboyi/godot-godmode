import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import assert from 'node:assert/strict';
import {root,endpoint,alive,fault,atomic} from '../lib/config.mjs';
import {execute} from '../lib/commands.mjs';

export const out=path.join(root,'tests','out');
export const report=(name,value)=>atomic(path.join(out,name+'.json'),JSON.stringify(value,null,2)+'\n');
export const fixture=(script,extra='',name='Main')=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gp-lab-'));
  const write=(file,content)=>fs.writeFileSync(path.join(dir,file),content);
  write('project.godot',[
    'config_version=5','[application]','config/name="Pipeline Lab"','run/main_scene="res://main.tscn"',
    '[display]','window/size/viewport_width=420','window/size/viewport_height=260','window/vsync/vsync_mode=0',
    '[rendering]','renderer/rendering_method="gl_compatibility"',''
  ].join('\n'));
  write('main.tscn',['[gd_scene format=3]','[ext_resource type="Script" path="res://main.gd" id="1"]',
    '[node name="'+name+'" type="Node"]','script = ExtResource("1")',extra,''].join('\n'));
  write('main.gd',script);
  return dir;
};
export function removeFixture(dir) {
  assert.equal(path.dirname(dir),path.resolve(os.tmpdir()));
  assert(path.basename(dir).startsWith('gp-lab-'));
  assert(!endpoint({project_path:dir},'editor'));
  if(fs.existsSync(path.join(dir,'.godot')))assert.equal(fs.readdirSync(path.join(dir,'.godot'),{withFileTypes:true}).filter(x=>
    /^godot_pipeline_runtime.*\.json$/.test(x.name)).length,0);
  fs.rmSync(dir,{recursive:true,maxRetries:8,retryDelay:200});
}
export async function until(fn,timeout=10000) {
  const end=Date.now()+timeout;
  while(Date.now()<end) {
    const value=await fn();
    if(value)return value;
    await delay(40);
  }
  throw Error('Condition timed out after '+timeout+'ms');
}
export class Client {
  id=0;
  pending=new Map();
  notifications=[];
  constructor(project_path, environment={}) {
    this.project=project_path;
    this.server=spawn(process.env.GP_TEST_HOST||process.execPath,process.env.GP_TEST_HOST?[]:[path.join(root,'bin','godot-pipeline-mcp.mjs')],{windowsHide:true,env:{...process.env,...environment},stdio:['pipe','pipe','inherit']});
    this.exit=once(this.server,'exit');
    createInterface({input:this.server.stdout}).on('line',line=>{
      const message=JSON.parse(line);
      const req=this.pending.get(message.id);
      if (!req) {this.notifications.push(message);return;}
      clearTimeout(req.timer);
      this.pending.delete(message.id);
      if(message.error)req.reject(Object.assign(Error(message.error.message),message.error));
      else req.resolve({...message.result,elapsed:performance.now()-req.time});
    });
    this.server.once('exit',()=>{
      for(const req of this.pending.values()) {clearTimeout(req.timer);req.reject(Error('Unexpected MCP exit'));}
      this.pending.clear();
    });
  }
  send(method,params={},id) {
    this.server.stdin.write(JSON.stringify({jsonrpc:'2.0',method,params,id})+'\n');
  }
  request(method,params={},timeout=120000) {
    const id=++this.id;
    const promise=new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{this.pending.delete(id);reject(Error('MCP timeout '+method));},timeout);
      this.pending.set(id,{resolve,reject,timer,time:performance.now()});
      this.send(method,params,id);
    });
    return promise;
  }
  async init(version='2025-11-25') {
    const init=await this.request('initialize',{protocolVersion:version,capabilities:{},clientInfo:{name:'integration',version:'2'}});
    assert.equal(init.protocolVersion,version);
    this.send('notifications/initialized');
    return init;
  }
  raw(tool,args={}) {
    return this.request('tools/call',{name:'godot_'+tool,arguments:{project_path:this.project,...args}},Math.max(120000,(args.timeout||0)+12000));
  }
  async call(tool,args={},expected) {
    const res=await this.raw(tool,args);
    const value=JSON.parse(res.content[0].text);
    if(res.structuredContent)assert.deepEqual(res.structuredContent,value);
    if(expected) {assert(res.isError);assert.equal(value.errorCode,expected,JSON.stringify(value));}
    else if(res.isError||!value.ok)throw fault(value.errorCode,value.message,value.details);
    return {...value,elapsed:res.elapsed};
  }
  runtime(instance,tool,args,expected) {
    return this.call('runtime_'+tool,{instance,...args},expected);
  }
  async close() {
    this.server.stdin.end();
    const timer=setTimeout(()=>this.server.kill(),5000);
    const [code]=await this.exit;
    clearTimeout(timer);
    assert.equal(code,0);
  }
}
export async function stopOwned(project_path,owned){
  for(const [instance,pid] of owned) {
    const p={project_path,instance:instance||undefined};
    if(!alive(pid))continue;
    assert.equal(endpoint(p,'runtime')?.pid,pid);
    const result=await execute('runtime.stop',{project_path,...(instance?{instance}:{})});
    assert(result.stopped&&!result.forced&&!alive(pid));
  }
}
