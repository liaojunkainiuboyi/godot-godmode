import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {endpoint,projectFile,listRuntimeInstances,summary,validInstance} from './config.mjs';
import {execute} from './commands.mjs';

const json='application/json';
const digest=s=>createHash('sha256').update(s).digest('hex');
const failure=(rpcCode,message)=>Object.assign(Error(message),{rpcCode});
const imageLimit=4*1024*1024;
export function inlineImage(route,args,value) {
  if(args.embed_image===false || !/\.(capture|compare)$/.test(route))return;
  const file=route.endsWith('.compare')?(value.diff_path??value.details?.diff_path):value.path;
  if(!file||typeof file!=='string')return;
  try{
    const stat=fs.statSync(file);
    if(!stat.isFile() || stat.size>imageLimit){
      value.image_omitted='Image exceeds 4 MiB or is not a regular file';
      return;
    }
    const bytes=fs.readFileSync(file);
    if(bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a')return {type:'image',data:bytes.toString('base64'),mimeType:'image/png'};
  } catch {value.image_omitted='PNG is no longer available';}
}

// The URI index is populated exclusively from successful project calls and
// GODOT_PROJECT_PATH. No user-supplied URI is interpreted as a file name.
export class Resources {
  index=new Map();
  projects=new Map();
  subscriptions=new Map();
  listened=false;
  constructor(send) {
    this.send=send;
    this.index.set('godot://pipeline/capabilities',{name:'Godot Pipeline capabilities',get:()=>({
      version:'3.1.0',discovery:'Call godot_doctor(project_path) to enumerate project resources.',
      resources:['status','tree','logs','ui_tree','events','perf','profile_status'],
      poll_ms:500,signal_history:512,max_subscriptions:16,inline_png_bytes:imageLimit
    })});
    this.remember({project_path:process.env.GODOT_PROJECT_PATH||process.cwd()});
  }
  remember(args,route) {
    // Rebuild the resource index only when discovery can change. A property
    // read should not trigger another full scan of .godot or every sibling PID.
    const project_path=path.resolve(args.project_path||'.');
    const id=digest(project_path).slice(0,16);
    const prior=this.projects.get(id);
    if(prior&&prior.has(args.instance||'')&&route&&!['doctor','runtime.instances','runtime.launch','runtime.stop'].includes(route))return;
    if(!fs.existsSync(projectFile({project_path})))return;
    if(!this.projects.has(id) && this.projects.size>=32)return;
    const entries=this.projects.get(id)??new Set(['']);
    this.projects.set(id,entries);
    if(args.instance && validInstance(args.instance))entries.add(args.instance);
    for(const {instance_id} of listRuntimeInstances({project_path}))entries.add(instance_id);
    const before=this.index.size;
    const add=(suffix,get)=>{
      const uri='godot://'+id+'/'+suffix;
      this.index.set(uri,{name:path.basename(project_path)+' / '+suffix,get});
    };
    add('project',()=>({project_path,editor:summary({project_path},'editor'),instances:listRuntimeInstances({project_path})}));
    const make=(role,instance,op)=>{
      const p={project_path,timeout:2500,...(instance?{instance}:{})};
      if(op==='tree')p.max_depth=3;
      if(op==='logs')p.limit=40;
      if(op==='events')p.limit=512;
      if(op==='ui_tree')p.only_visible=true;
      const cmd=role==='editor'&&op==='tree'?'scene.tree':role+'.'+op;
      add(role+'/'+(role==='runtime'?(instance||'default')+'/':'')+op,async()=>{
        if(!endpoint(p,role))return {offline:true,role,instance};
        return execute(cmd,p);
      });
    };
    for(const op of ['status','tree','logs'])make('editor','',op);
    for(const instance of [...entries].slice(0,64))
      for(const op of ['status','tree','logs','ui_tree','events','perf','profile_status'])make('runtime',instance,op);
    if(this.listened && this.index.size!==before)this.send({jsonrpc:'2.0',method:'notifications/resources/list_changed'});
  }
  async read(uri) {
    const item=this.index.get(uri);
    if(!item)throw failure(-32002,'Unknown Godot resource');
    let text;
    try{text=JSON.stringify(await item.get());}
    catch(err){text=JSON.stringify({errorCode:err.errorCode??'UNAVAILABLE',message:err.message});}
    if(Buffer.byteLength(text)>4194304)text=JSON.stringify({errorCode:'TOO_LARGE',message:'Use a scoped tool query.'});
    return {contents:[{uri,mimeType:json,text}]};
  }
  async handle(method,params) {
    const uri=params.uri;
    if(method==='resources/list') {
      this.listened=true;
      const start=Number(params.cursor??0);
      if(!Number.isSafeInteger(start)||start<0||start>this.index.size)throw failure(-32602,'Invalid cursor');
      const resources=Array.from(this.index).slice(start,start+100).map(([uri,r])=>({uri,name:r.name,mimeType:json}));
      return {resources,...(start+100<this.index.size?{nextCursor:String(start+100)}:{})};
    }
    if(method==='resources/templates/list')return {resourceTemplates:[]};
    if(method==='resources/read')return this.read(uri);
    if(method==='resources/unsubscribe'){
      const subscription=this.subscriptions.get(uri);
      if(subscription)clearInterval(subscription.timer);
      this.subscriptions.delete(uri);
      return {};
    }
    if(method!=='resources/subscribe')throw failure(-32601,'Unknown resource method');
    if(this.subscriptions.has(uri))return {};
    if(this.subscriptions.size>=16)throw failure(-32602,'Subscription limit reached');
    if(!this.index.has(uri))throw failure(-32002,'Unknown resource');
    const sub={busy:true};
    this.subscriptions.set(uri,sub);
    const sample=async()=>digest((await this.read(uri)).contents[0].text);
    sub.last=await sample();
    if(this.subscriptions.get(uri)!==sub)return {};
    sub.busy=false;
    sub.timer=setInterval(async()=>{
      if(sub.busy)return;
      sub.busy=true;
      try{
        const next=await sample();
        if(sub.last!==next && this.subscriptions.get(uri)===sub) {
          sub.last=next;
          this.send({jsonrpc:'2.0',method:'notifications/resources/updated',params:{uri}});
        }
      }finally{sub.busy=false;}
    },500);
    sub.timer.unref();
    return {};
  }
  close() {
    for(const sub of this.subscriptions.values())clearInterval(sub.timer);
    this.subscriptions.clear();
  }
}
