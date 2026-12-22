import {explore,replay} from './explore.mjs';
export async function run(ctx){
 if(ctx.op==='animation')return (await import('./animation.mjs')).run(ctx);
 if(ctx.op==='ui')return (await import('./ui.mjs')).run(ctx);
 if(['multiplayer','session'].includes(ctx.op))return (await import('./network.mjs')).run(ctx);
 if(['trace','compare_trace','converge','lockstep'].includes(ctx.op))return (await import('./trace.mjs')).run(ctx);
 if(ctx.op==='tests')return (await import('./tests.mjs')).tests(ctx);
 if(ctx.op==='explore')return explore(ctx);
 if(ctx.op==='replay')return replay(ctx);
 if(ctx.op==='repair')return (await import('./repair.mjs')).repair(ctx);
 return (await import('./bugs.mjs')).run(ctx);
}
