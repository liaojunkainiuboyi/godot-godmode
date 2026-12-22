import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {adapter} from './managed-config.mjs';
import {workspaceEdit,offset} from './workspace-edit.mjs';
import {fault} from './config.mjs';

const canonical=file=>process.platform==='win32'?fs.realpathSync.native(file).toLowerCase():fs.realpathSync(file);
export class ManagedLsp {
  seq=0;
  docs=new Map();
  diagnostics=new Map();
  constructor(project) {
    this.project=project;
    this.folder={uri:pathToFileURL(project).href,name:path.basename(project)};
    this.wire=adapter('omnisharp',['-lsp','-s',project,'-hpid',String(process.pid)],project);
    this.wire.onmessage=msg=>{
      if(msg.method==='textDocument/publishDiagnostics') {
        try{
          const key=canonical(fileURLToPath(msg.params.uri));
          this.diagnostics.set(key,msg.params.diagnostics);
        }catch{}
      }
      if(msg.method&&msg.id!=null){
        let result=null;
        if(msg.method==='workspace/configuration')result=msg.params.items.map(()=>({}));
        if(msg.method==='workspace/workspaceFolders')result=[this.folder];
        if(msg.method==='workspace/applyEdit')result={applied:false,failureReason:'Use the explicit rename apply option'};
        this.wire.send({jsonrpc:'2.0',id:msg.id,result});
      }
    };
  }
  notify(method,params){this.wire.send({jsonrpc:'2.0',method,params});}
  async request(method,params){
    const id=++this.seq;
    this.wire.send({jsonrpc:'2.0',method,params,id});
    const reply=await this.wire.wait(x=>!x.method&&x.id===id,this.until,method);
    if(reply.error)throw fault('LSP_ERROR',reply.error.message,reply.error.data);
    return reply.result;
  }
  async run(op,p,until){
    this.until=until;
    if(!this.capabilities){
      try{
        const init=await this.request('initialize',{processId:process.pid,rootUri:this.folder.uri,
          rootPath:this.project,workspaceFolders:[this.folder],capabilities:{workspace:{configuration:true},
          textDocument:{documentSymbol:{hierarchicalDocumentSymbolSupport:true}}}});
        this.capabilities=init.capabilities;
        this.notify('initialized',{});
      }catch(err){this.broken=true;throw fault('LSP_ERROR',err.message,{stderr:this.wire.stderr});}
    }
    const info={language:'csharp',adapter_pid:this.wire.child.pid,ignored_empty_frames:this.wire.emptyFrames};
    if(op==='ping')return {...info,initialized:true,capabilities:this.capabilities};
    if(op==='shutdown')return {...info,shutdown:true};
    const file=fs.realpathSync.native(p.file);
    const key=canonical(file);
    const text=fs.readFileSync(file,'utf8'),uri=pathToFileURL(file).href;
    const prev=this.docs.get(file);
    let version=prev?.version??0;
    if(!prev||prev.text!==text){
      this.diagnostics.delete(key);
      version++;
      if(!prev)this.notify('textDocument/didOpen',{textDocument:{uri,version,languageId:'csharp',text}});
      else this.notify('textDocument/didChange',{textDocument:{uri,version},contentChanges:[{text}]});
      this.docs.set(file,{text,version});
    }
    const options={textDocument:{uri}};
    if(op==='diagnostics'){
      // Treat an explicit, empty diagnostic notification as a real success.
      // A timed-out server never counts as a clean compile.
      if(!this.diagnostics.has(key))await this.wire.wait(()=>this.diagnostics.has(key),until,'publishDiagnostics');
      return {...info,uri,diagnostics:this.diagnostics.get(key)};
    }
    if(op==='symbols')return {...info,uri,symbols:await this.request('textDocument/documentSymbol',options)};
    const position={line:p.line,character:p.character};
    offset(text,position);
    options.position=position;
    if(op==='references')options.context={includeDeclaration:true};
    if(op==='rename')options.newName=p.new_name;
    if(op==='completion')options.context={triggerKind:1};
    const result=await this.request('textDocument/'+(op==='signature'?'signatureHelp':op),options);
    if(op==='rename'){
      if(fs.readFileSync(file,'utf8')!==text||Date.now()>=until)throw fault('EDIT_CONFLICT','Document changed or request expired');
      const change=workspaceEdit({...p,project_path:this.project},result,'.cs');
      if(change.applied){
        for(const file of change.files)if(this.docs.delete(file)){
          this.diagnostics.delete(canonical(file));
          this.notify('textDocument/didClose',{textDocument:{uri:pathToFileURL(file).href}});
        }
      }
      return {...info,uri,...change};
    }
    if(op==='completion'){
      const entries=result?.items??result??[];
      return {...info,uri,count:entries.length,completion:entries.slice(0,p.limit??100)};
    }
    return {...info,uri,[op]:result};
  }
  async close(){
    const child=this.wire.child;
    if(child.exitCode!=null||child.signalCode!=null)return;
    this.until=Date.now()+1500;
    try{await this.request('shutdown',null);this.notify('exit',null);}catch{}
    this.wire.close();
    setTimeout(()=>{if(child.exitCode==null&&child.signalCode==null)child.kill();},2000).unref();
  }
}
