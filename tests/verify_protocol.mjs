import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {Client,report} from './testkit.mjs';
import {ProtocolSocket} from '../lib/protocol-socket.mjs';
import {commands} from '../lib/commands.mjs';
import {tools} from '../lib/toolbox.mjs';
import {root} from '../lib/config.mjs';
const r={ok:false,checks:[],versions:[],commands:Object.keys(commands).length,tools:tools.size};
const check=(label,value)=>{assert.ok(value,label);r.checks.push(label);};
const fake=()=>Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough()});
const frame=x=>{
  const json=JSON.stringify(x);
  return Buffer.from('Content-Length: '+Buffer.byteLength(json)+'\r\n\r\n'+json);
};
try{
  const adapter=fake(),wire=new ProtocolSocket(adapter,'omnisharp');
  const received=[];
  wire.onmessage=msg=>received.push(msg);
  const pending=wire.wait(m=>m.id===7,Date.now()+2500,'UTF-8 reply');
  const message={id:7,jsonrpc:'2.0',result:'示例·门 101'};
  const bytes=Buffer.concat([frame(null),frame({method:'initialized'}),frame(message)]);
  for(const b of bytes)adapter.stdout.write(Buffer.from([b]));
  const response=await pending;
  check('skip uncorrelated null and reassemble split UTF-8',response.result===message.result&&received.length===2&&wire.emptyFrames===1);
  const timed=wire.wait(m=>m.id===9,Date.now()+40,'timeout');
  adapter.stdout.write(frame(null));
  await assert.rejects(timed,{errorCode:'TIMEOUT'});
  check('null never resolves a request',wire.emptyFrames===2);
  wire.close();
  const strict=fake(),normal=new ProtocolSocket(strict,'DAP');
  const rejected=normal.wait(()=>true,Date.now()+200,'invalid frame');
  strict.stdout.write(frame(null));
  await assert.rejects(rejected,/invalid frame/);
  check('other protocols remain strict',normal.emptyFrames===0);
  const routed=new Set();
  for(const tool of tools.values()){
    const ops=tool.spec.inputSchema.properties.op?.enum??[undefined];
    for(const op of ops)routed.add(tool.route({op}));
  }
  r.operations=routed.size;
  r.cli_only=Object.keys(commands).filter(k=>!routed.has(k));
  check('all advertised operations map to commands',[...routed].every(x=>Object.hasOwn(commands,x)));
  for(const v of ['2024-11-05','2025-03-26','2025-06-18','2025-11-25']){
    const c=new Client(root);
    try{
      const init=await c.init(v);
      const list=await c.request('tools/list');
      const reply=await c.raw('doctor');
      check('initialize and doctor '+v,init.serverInfo.version==='3.1.0'&&list.tools.length===23&&
        JSON.parse(reply.content[0].text).pipeline==='3.1.0'&&!!reply.structuredContent===(v>='2025-06-18'));
      r.versions.push(v);
      if(v==='2025-11-25'){
        await c.call('editor_capture',{pos:[0,0,0],op:'compare',actual:'a.png',reference:'b.png'},'INVALID_ARGUMENT');
        await c.call('editor_capture',{pos:[0,0,0],output_path:'bad.txt'},'INVALID_ARGUMENT');
        check('invalid camera capture rejected before any bridge request',true);
      }
    }finally{await c.close();}
  }
  // Same stdio connection must preserve validation on a warmed inventory.
  for (const [profile,mode] of [['full','full'],['read','full'],['play','full'],['full','search']]) {
    const c=new Client(root,{GP_PROFILE:profile,GP_DISCOVERY:mode,GP_TOOLSETS:'',GP_EXTENSION_PROJECT:''});
    try {
      await assert.rejects(c.request('tools/list'),{code:-32602});
      const init=await c.init('2025-06-18');
      assert.equal(init.capabilities.tools.listChanged,false);
      const first=await c.request('tools/list');
      const firstJSON=JSON.stringify(first.tools);
      if(mode==='search')assert.deepEqual(first.tools.map(t=>t.name),['godot_find','godot_dispatch']);
      else assert.equal(firstJSON,JSON.stringify((await import('../lib/access.mjs')).inventory(profile)));
      const burst=await Promise.all(Array.from({length:8},()=>c.request('tools/list')));
      assert(burst.every(r=>JSON.stringify(r.tools)===firstJSON && r.resultType===undefined));
      const meta={'io.modelcontextprotocol/protocolVersion':'2026-07-28','io.modelcontextprotocol/clientCapabilities':{}};
      const current=await c.request('tools/list',{_meta:meta});
      assert.equal(current.resultType,'complete');
      assert.equal(current.cacheScope,'private');
      assert.equal(JSON.stringify(current.tools),firstJSON);
      await assert.rejects(c.request('tools/list',{_meta:{...meta,'io.modelcontextprotocol/protocolVersion':'2099-12-31'}}),{code:-32022});
      await assert.rejects(c.request('tools/list',null),{code:-32602});
      await c.init('2025-11-25');
      const after=await c.request('tools/list');
      check('isolated static list, repeated queries, metadata and reinitialize '+profile+'/'+mode,after.resultType===undefined&&JSON.stringify(after.tools)===firstJSON);
    } finally {await c.close()}
  }
  r.discovery=await (await import('./verify_discovery.mjs')).verifyDiscovery(check);
  r.ok=true;
}catch(e){r.error=e.stack;r.details=e.details;process.exitCode=1;}
report('protocol',r);console.log(JSON.stringify(r));
