// The in-memory scheduler covers one MCP connection. Election over a local
// OS-owned listener also covers concurrent CLI invocations and other clients.
// There is no listening TCP port, lockfile to steal or data to exchange.
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {pipeName} from './local-session.mjs';
import {fault,roleKey} from './config.mjs';
import {checkCancelled,remaining} from './requests.mjs';

export async function launchLock(p,role,run){
  const project=fs.realpathSync(p.project_path);
  const key=roleKey(p,role);
  const local=pipeName(project,'launch:'+ (process.platform==='win32'?key.toLowerCase():key));
  const address=process.platform==='linux'?'\0godot-'+path.basename(local):local;
  const until=Date.now()+remaining(p.timeout);
  while(Date.now()<until) {
    checkCancelled();
    const server=net.createServer(peer=>peer.destroy());
    try{
      const ready=once(server,'listening');
      server.listen({path:address,exclusive:true});
      await ready;
    }catch(err){
      if(server.listening)server.close();
      if(err.code!=='EADDRINUSE')throw err;
      await delay(Math.min(40,Math.max(1,until-Date.now())));
      continue;
    }
    try{
      checkCancelled();
      if(Date.now()>=until)break;
      return await run({...p,timeout:remaining(until-Date.now())},role);
    }finally{server.close();}
  }
  throw fault('TIMEOUT','Another launch for this project and instance is still starting');
}
