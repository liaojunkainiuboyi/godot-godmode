import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { abortSignal, checkCancelled } from './requests.mjs';
import { workspaceEdit, offset } from './workspace-edit.mjs';
import { ProtocolSocket, protocolError } from './protocol-socket.mjs';

export async function lsp(command, p) {
  const port = p.port ?? 6005;
  const until = Date.now() + (p.timeout ?? 10000);
  const rootUri = pathToFileURL(p.project_path).href;
  const text = p.file ? await readFile(p.file, 'utf8') : null;
  checkCancelled();
  const wire = new ProtocolSocket(port, 'LSP');
  const signal=abortSignal();
  const cancel=()=>wire.close();
  signal?.addEventListener('abort',cancel,{once:true});
  let id = 0, otherProject;
  wire.onmessage = msg => {
    if (msg.method === 'gdscript_client/changeWorkspace') otherProject = msg.params.path;
    if (msg.method && msg.id != null) {
      wire.send({ jsonrpc: '2.0', id: msg.id, result: null });
    }
  };
  const notify = (method, params) => wire.send({ jsonrpc: '2.0', method, params });
  const request = async (method, params) => {
    const key = ++id;
    wire.send({ jsonrpc: '2.0', id: key, method, params });
    const msg = await wire.wait(m => !m.method && m.id === key, until, method);
    if (msg.error) throw protocolError('LSP ' + method + ': ' + msg.error.message);
    if (otherProject) throw protocolError('LSP belongs to a different project: ' + otherProject);
    return msg.result;
  };
  try {
    const init = await request('initialize', {
      processId: process.pid, rootUri, rootPath: p.project_path.replaceAll('\\', '/'),
      workspaceFolders: [{ uri: rootUri, name: path.basename(p.project_path) }],
      capabilities: { textDocument: { documentSymbol: { hierarchicalDocumentSymbolSupport: true } } }
    });
    if (!init?.capabilities) throw protocolError('LSP initialize did not return capabilities');
    notify('initialized', {});
    if (command === 'ping') return { port, initialized: true, ...init };
    const uri = pathToFileURL(p.file).href;
    notify('textDocument/didOpen', {
      textDocument: { uri, languageId: 'gdscript', version: 1, text }
    });
    if (command === 'symbols') {
      const symbols = await request('textDocument/documentSymbol', { textDocument: { uri } });
      return { port, uri, symbols };
    }
    if(['definition','references','rename','hover','completion','signature'].includes(command)){
      const position={line:p.line,character:p.character};
      offset(text,position);
      const options={textDocument:{uri},position};
      if(command==='references')options.context={includeDeclaration:true};
      if(command==='rename')options.newName=p.new_name;
      if(command==='completion')options.context={triggerKind:1};
      const method=command==='signature'?'signatureHelp':command;
      const response=await request('textDocument/'+method,options);
      if(command==='rename'){
        if(text!==await readFile(p.file,'utf8'))throw protocolError('Source changed during rename','EDIT_CONFLICT');
        return {port,uri,...workspaceEdit(p,response)};
      }
      if(command==='completion'){
        const entries=response?.items??response??[];
        return {port,uri,count:entries.length,completion:entries.slice(0,p.limit??100)};
      }
      return {port,uri,[command]:response??null};
    }
    const result = await wire.wait(m => {
      if (m.method !== 'textDocument/publishDiagnostics') return false;
      try { return !path.relative(fileURLToPath(m.params.uri), p.file); }
      catch { return false; }
    }, until, 'textDocument/publishDiagnostics');
    return { port, uri, diagnostics: result.params.diagnostics };
  } finally {
    signal?.removeEventListener('abort',cancel);
    wire.close();
  }
}
