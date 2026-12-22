import path from 'node:path';
import {adapter,managedPaths} from './managed-config.mjs';
import {endpoint,fault,invalid} from './config.mjs';

export class ManagedDap {
  seq=0;
  eventId=0;
  stopped=null;
  started=false;
  ended=false;
  output=[];
  breakpoints=new Map();
  constructor(project){
    this.project=project;
    this.wire=adapter('netcoredbg',['--interpreter=vscode'],project);
    this.wire.onmessage=m=>{
      if(m.event==='process')this.pid=m.body?.systemProcessId;
      if(m.event==='stopped'){this.stopped=m.body;this.eventId++;}
      if(m.event==='continued')this.stopped=null;
      if(['terminated','exited'].includes(m.event)){this.ended=true;this.stopped=null;}
      if(m.event==='breakpoint') {
        const bp=m.body?.breakpoint;
        if(bp?.id!=null)this.breakpoints.set(bp.id,bp);
      }
      if(m.event==='output') {
        this.output.push({category:m.body.category,text:String(m.body.output).slice(0,2048)});
        if(this.output.length>200)this.output.shift();
      }
    };
  }
  async request(command,args={}){
    const seq=++this.seq;
    if(Date.now()>=this.until)throw fault('TIMEOUT','C# adapter deadline exceeded');
    this.wire.send({seq,type:'request',command,arguments:args});
    const reply=await this.wire.wait(m=>m.type==='response'&&m.request_seq===seq,this.until,command);
    if(!reply.success)throw fault('DAP_ERROR',command+': '+(reply.message||'request failed'),reply.body);
    return reply.body??{};
  }
  async setFile(file,lines) {
    const source={name:path.basename(file),path:file};
    const result=await this.request('setBreakpoints',{source,lines,breakpoints:lines.map(line=>({line})),sourceModified:false});
    for(const [id,bp] of this.breakpoints)if(bp.source?.path===file)this.breakpoints.delete(id);
    for(const bp of result.breakpoints??[])if(bp.id!=null)this.breakpoints.set(bp.id,{...bp,source:bp.source??source});
    return result;
  }
  async stoppedAfter(before){
    if(this.eventId===before && !this.ended)
      await this.wire.wait(m=>['stopped','terminated','exited'].includes(m.event),this.until,'managed breakpoint');
    if(this.ended||!this.stopped)throw fault('NO_SESSION','The .NET process exited before stopping',this.output.slice(-8));
  }
  async run(op,p,until) {
    this.until=until;
    if(!this.capabilities){
      try{
        this.capabilities=await this.request('initialize',{adapterID:'coreclr',clientID:'godot-pipeline',
          linesStartAt1:true,columnsStartAt1:true,pathFormat:'path',supportsVariableType:true,
          supportsRunInTerminalRequest:false,supportsProgressReporting:false});
      }catch(err){this.broken=true;throw fault('DAP_ERROR',err.message,{stderr:this.wire.stderr});}
    }
    const info=()=>({language:'csharp',adapter_pid:this.wire.child.pid,pid:this.pid,stopped:this.stopped});
    if(op==='probe')return {...info(),initialized:true,active:this.started&&!this.ended,
      capabilities:this.capabilities,breakpoints:[...this.breakpoints.values()]};
    if(op==='disconnect')return {...info(),disconnected:true,terminate:this.owned??false};
    if(op==='output')return {...info(),output:this.output.slice(-(p.limit??40))};
    if(['launch','attach'].includes(op)){
      if(this.started)throw fault('CONFLICT','Disconnect the current C# session first');
      this.owned=op==='launch';
      if(op==='attach'){
        const target=endpoint({project_path:this.project,instance:p.instance},'runtime');
        if(!target||target.pid!==p.pid)invalid('Attach only to a matching game launched for this project and instance');
      }
      try{
        if(this.owned) {
          const args=['--path',this.project,...(p.headless?['--headless']:[]),...(p.scene?[p.scene]:[])];
          await this.request('launch',{program:managedPaths.mono,args,cwd:this.project,
            justMyCode:true,stopAtEntry:false,console:'internalConsole'});
        }else{
          await this.request('attach',{processId:p.pid,justMyCode:true});
          this.pid=p.pid;
        }
        this.started=true;
        if(p.file)await this.setFile(p.file,p.lines);
        await this.request('configurationDone');
      }catch(err){this.broken=true;throw err;}
      if(p.wait)await this.stoppedAfter(0);
      return {...info(),started:true,breakpoints:[...this.breakpoints.values()]};
    }
    if(!this.started||this.ended)throw fault('NO_SESSION','Start a managed launch or attach session');
    if(op==='breakpoints')return {...info(),...await this.setFile(p.file,p.lines)};
    if(op==='threads')return {...info(),...await this.request('threads')};
    if(op==='pause'&&!this.stopped){
      const before=this.eventId;
      const {threads}=await this.request('threads');
      await this.request('pause',{threadId:p.thread_id??threads[0].id});
      await this.stoppedAfter(before);
    }
    if(op==='stack'&&!this.stopped)return {...info(),stackFrames:[]};
    if(!this.stopped)throw fault('NOT_STOPPED','Wait for a breakpoint or use pause');
    const threadId=p.thread_id??this.stopped.threadId;
    const stack=async()=> (await this.request('stackTrace',{threadId,startFrame:0,levels:64})).stackFrames;
    if(op==='continue'){
      const before=this.eventId;
      await this.request('continue',{threadId});
      if(this.eventId===before)this.stopped=null;
      return {...info(),continued:true};
    }
    if(op==='step'){
      const before=this.eventId;
      await this.request(({into:'stepIn',over:'next',out:'stepOut'})[p.mode],{threadId});
      await this.stoppedAfter(before);
      return {...info(),mode:p.mode,stackFrames:await stack()};
    }
    const stackFrames=await stack();
    if(op==='stack'||op==='pause')return {...info(),stackFrames};
    const frameId=p.frame_id??stackFrames[0]?.id;
    if(frameId==null)throw fault('NOT_STOPPED','No stopped frame available');
    if(op==='eval')return {...info(),frameId,...await this.request('evaluate',{frameId,expression:p.expr,context:'watch'})};
    if(op==='vars'){
      const {scopes}=await this.request('scopes',{frameId});
      for(const scope of scopes){
        if(!scope.variablesReference)continue;
        scope.variables=(await this.request('variables',{variablesReference:scope.variablesReference,count:p.limit??100})).variables;
      }
      return {...info(),frameId,scopes};
    }
    invalid('Unsupported C# debug operation '+op);
  }
  async close(){
    const child=this.wire.child;
    if(child.exitCode!=null||child.signalCode!=null)return;
    this.until=Date.now()+4000;
    try{await this.request('disconnect',{terminateDebuggee:!!this.owned});}catch{}
    this.wire.close();
    setTimeout(()=>{if(child.exitCode==null&&child.signalCode==null)child.kill();},2000).unref();
  }
}
