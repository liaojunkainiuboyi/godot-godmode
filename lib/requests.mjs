import { AsyncLocalStorage } from 'node:async_hooks';
import path from 'node:path';
import fs from 'node:fs';
import { fault } from './config.mjs';

// All subcalls of a tool invocation share one deadline, including time in the queue.
const context = new AsyncLocalStorage();
// Release inputs held by a failed scenario even after its client cancelled.
// Callers must bind cleanup to the same live bridge, with its own deadline.
export const outsideRequest=task=>context.exit(task);
export const currentRequest = () => context.getStore();
export const abortSignal = () => currentRequest()?.controller.signal;
export const remaining = timeout => Math.max(1, Math.min(timeout, (currentRequest()?.until ?? Infinity) - Date.now()));
export function checkCancelled() {
  const request = currentRequest();
  if (!request) return;
  if (Date.now() >= request.until && !request.controller.signal.aborted) request.expire();
  request.controller.signal.throwIfAborted();
}

function scope(target, args) {
  if(args.project_path!==undefined&&typeof args.project_path!=='string')throw fault('INVALID_ARGUMENT','project_path must be a string');
  let project = path.resolve(args.project_path || '.');
  // Keep junctions and temporary DAP aliases in the same scheduling scope.
  try{project=fs.realpathSync.native(project)}catch{}
  const win = process.platform === 'win32';
  const key = win ? project.toLowerCase() : project;
  let lane = 'editor';
  if (target === 'doctor' || target === 'runtime.instances') return null;
  if (target.startsWith('project.') || target.startsWith('blender.') || target.startsWith('build.') || target==='review.functions' || target==='review.movie' || target==='qa.repair') lane='*';
  else if (/^(runtime|world|review|qa)\./.test(target)) {
    const instance = args.instance ?? '';
    lane = ['qa.lockstep','qa.converge','qa.multiplayer','qa.session'].includes(target) || target === 'runtime.stop' && args.all ? 'runtime:*' : 'runtime:' + (win ? String(instance).toLowerCase() : instance);
  } else if (target.startsWith('lsp.') || target.startsWith('debug.')) {
    lane = target.split('.')[0] + ':' + (args.language || 'gdscript') + ':' + (args.port ?? 'default');
  } else if (['install','uninstall','script.import'].includes(target)) lane = '*';
  return {key, lane};
}
function overlaps(a,b) {
  if (!a || !b || a.key !== b.key) return false;
  if (a.lane === b.lane || a.lane === '*' || b.lane === '*') return true;
  return (a.lane === 'runtime:*' && b.lane.startsWith('runtime:')) ||
         (b.lane === 'runtime:*' && a.lane.startsWith('runtime:'));
}

// A project-wide barrier does not block unrelated projects. Cancelled queued
// entries stay linked until their predecessors settle, so later writes never pass them.
export class Scheduler {
  slots = new Set();
  submit(target, args, controller, task) {
    if (this.slots.size >= 256) throw fault('BUSY','At most 256 operations may be pending');
    const timeout = Number.isSafeInteger(args.timeout) && args.timeout > 0 && args.timeout <= 2147483647 ? args.timeout : 30000;
    const request = {
      controller, until: Date.now()+timeout,
      expire: () => controller.abort(fault('TIMEOUT', target + ' exceeded its deadline'))
    };
    const lane = scope(target,args);
    const timer = setTimeout(request.expire, timeout);
    const before = Array.from(this.slots).filter(s=>overlaps(s.lane,lane)).map(s=>s.done);
    const slot = {lane};
    // Finish parsing this batch first, so ping and cancel never wait for a
    // prior request's synchronous validation or initial filesystem reads.
    if(!before.length)before.push(new Promise(resolve=>setImmediate(resolve)));
    const work = Promise.all(before).then(()=>context.run(request, async()=>{
      checkCancelled();
      return task();
    }));
    slot.done = work.catch(()=>{}).finally(()=>this.slots.delete(slot));
    this.slots.add(slot);
    const {signal} = controller;
    let listener;
    const aborted = new Promise((_,reject)=>{
      listener = ()=>reject(signal.reason);
      if (signal.aborted) listener();
      else signal.addEventListener('abort',listener,{once:true});
    });
    return Promise.race([work,aborted]).finally(()=>{
      clearTimeout(timer);
      signal.removeEventListener('abort',listener);
    });
  }
}
