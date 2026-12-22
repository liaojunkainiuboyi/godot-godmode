// Keep the 2026 protocol per-request, even on a pipe serving an older client.
// A legacy initialize never authorizes, changes, or supplies modern metadata.
export const CURRENT='2026-07-28';
export const LEGACY=['2024-11-05','2025-03-26','2025-06-18','2025-11-25'];
export const SERVER={name:'godot-pipeline',version:'3.1.0'};
const NS='io.modelcontextprotocol/',VERSION=NS+'protocolVersion',CAPS=NS+'clientCapabilities',CLIENT=NS+'clientInfo';
const record=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const err=(rpcCode,message,data)=>{throw Object.assign(new Error(message),{rpcCode,data})};
export function isModern(method,p,headers){
 const meta=p?._meta;
 return method==='server/discover'||(record(meta)&&(Object.hasOwn(meta,VERSION)||Object.hasOwn(meta,CAPS)))||
   !!(headers&&(headers['mcp-method']!==undefined||headers['mcp-name']!==undefined||
      headers['mcp-protocol-version']!==undefined&&!LEGACY.includes(headers['mcp-protocol-version'])));
}
function decodeName(value){
 if(typeof value!=='string'||/[^\x20-\x7e]/.test(value))return null;
 if(!value.startsWith('=?base64?')||!value.endsWith('?='))return value;
 const payload=value.slice(9,-2);
 const bytes=Buffer.from(payload,'base64');
 if(bytes.toString('base64')!==payload)return null;
 try{return new TextDecoder('utf-8',{fatal:true}).decode(bytes)}catch{return null}
}
export function validateRequest(method,p,headers){
 const meta=p?._meta;
 if(!record(meta)||typeof meta[VERSION]!=='string'||!record(meta[CAPS]))err(-32602,'Expected protocolVersion and clientCapabilities in params._meta');
 if(meta[CLIENT]!==undefined&&(!record(meta[CLIENT])||typeof meta[CLIENT].name!=='string'||typeof meta[CLIENT].version!=='string'))err(-32602,'Invalid clientInfo');
 const requested=meta[VERSION];
 if(headers){
   const name=method==='resources/read'?p.uri:['tools/call','prompts/get'].includes(method)?p.name:undefined;
   if(['resources/read','tools/call','prompts/get'].includes(method)&&typeof name!=='string')err(-32602,'Missing name or URI');
   if(headers['mcp-protocol-version']!==requested||headers['mcp-method']!==method||
     (name!==undefined?decodeName(headers['mcp-name'])!==name:headers['mcp-name']!==undefined))
     err(-32020,'Missing or mismatched MCP headers');
 }
 if(requested!==CURRENT)err(-32022,'Unsupported protocol version',{requested,supported:[CURRENT,...LEGACY.slice(headers?1:0).reverse()]});
 if(method==='initialize')err(-32601,'Use server/discover for this protocol version');
}
export function discover(full=false,http=false){
 return {
  supportedVersions:[CURRENT,...LEGACY.slice(http?1:0).reverse()],
  capabilities:{tools:{},...(full?{prompts:{},resources:{},completions:{}}:{})},
  instructions:full?'Pass project_path and instance explicitly. Use godot_project with op=catalog. Consult passed as well as ok.':
   'Use tools/list for operations permitted by this profile.'
 };
}
export function complete(result,method){
 const cached=['server/discover','tools/list','prompts/list','resources/list','resources/templates/list','resources/read'].includes(method);
 return {...result,resultType:'complete',_meta:{...result._meta,[NS+'serverInfo']:SERVER},
    ...(cached?{ttlMs:['server/discover','tools/list','prompts/list'].includes(method)?60000:0,cacheScope:'private'}:{})};
}
