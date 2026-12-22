import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';

// Godot on Windows shares editor_doc_cache-MAJOR.MINOR.res between patch
// releases. Running 4.7 and 4.7.2 in alternation can end an otherwise
// successful --import with 0xc0000005. Partition the *child's cache*, never
// the user's project, preferences, templates, or the game's user:// folder.
export function importEnv(binary,env=process.env) {
  if(process.platform!=='win32') return env;
  const exe=fs.realpathSync.native(binary);
  const peers=[exe,exe.replace(/_console\.exe$/i,'.exe')];
  const key=createHash('sha256');
  for(const file of new Set(peers)){
    const st=fs.statSync(file,{throwIfNoEntry:false,bigint:true});
    if(st)key.update(JSON.stringify([file.toLowerCase(),String(st.size),String(st.mtimeNs)]));
  }
  const home=env.GP_ENGINE_CACHE || path.join(env.LOCALAPPDATA||os.tmpdir(),'GodotPipeline','import-cache');
  const cache=path.resolve(home,key.digest('hex').slice(0,24));
  fs.mkdirSync(cache,{recursive:true});
  return {...env,LOCALAPPDATA:cache};
}
