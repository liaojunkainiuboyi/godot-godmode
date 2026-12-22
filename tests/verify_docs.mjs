import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {Client,report,out} from './testkit.mjs';
const missing=path.join(out,'no-project-here');
const c=new Client(missing),r={ok:false,checks:[]};
const call=(op,options={},code,extra={})=>c.call('project',{op,options,timeout:60000,...extra},code);
const check=(label,b)=>{assert(b,label);r.checks.push(label)};
try{
 fs.mkdirSync(out,{recursive:true});r.server=(await c.init()).serverInfo;
 const text=await call('docs',{class:'CharacterBody3D',member:'move_and_slide',kind:'method',refresh:true});
 r.version=text.engine;r.sample=text.items[0]?.signature;
 check('offline body and signature without an open project',!fs.existsSync(missing)&&text.items.length===1&&r.sample.startsWith('CharacterBody3D.move_and_slide(')&&text.items[0].description.length>20);
 const parent=await call('docs',{class:'CharacterBody3D',member:'add_child'});
 check('inherited methods',parent.items[0]?.owner==='Node'&&parent.lineage.at(-1)==='Object');
 const own=await call('docs',{class:'CharacterBody3D',member:'add_child',inherit:false});
 check('explicit inheritance control',own.count===0);
 const query=await call('docs',{query:'move_and_slide',limit:2});
 check('exact names rank above body-only matches',query.items[0]?.name==='move_and_slide'&&query.items.length===2&&query.truncated);
 const builtin=await call('docs',{class:'Vector3',member:'normalized'});
 check('built-in type signatures',builtin.items[0]?.signature.includes('Vector3.normalized('));
 const props=await call('docs',{class:'Node3D',member:'position',kind:'property'});
 check('typed properties with accessors',props.items[0]?.getter==='get_position');
 const base=await call('api',{class:'Node',query:'add_child'});r.cache=base.cache;
 const same=await call('api_diff',{before:base.cache});
 check('same release yields no changes',same.count===0&&same.summary.unchanged>10000);
 const fromDocs=await call('api_diff',{before:text.cache,class:'Node'});
 check('comments and prose ignored',fromDocs.count===0);
 const mock=JSON.parse(fs.readFileSync(base.cache)),node=mock.classes.find(x=>x.name==='Node');
 node.methods.find(x=>x.name==='add_child').arguments[0].type='Resource';
 node.methods.push({name:'synthetic_removed',arguments:[]});
 node.methods=node.methods.filter(x=>x.name!=='get_child_count');
 const prior=path.join(out,'synthetic-previous.json');fs.writeFileSync(prior,JSON.stringify(mock));
 const diff=await call('api_diff',{before:prior,class:'Node',kind:'method'});
 check('known add, removal, and typed argument change',diff.count===3&&diff.summary.added===1&&diff.summary.removed===1&&diff.summary.changed===1&&diff.items.some(v=>v.name==='add_child'&&v.action==='changed'));
 await call('api_diff',{before:prior},'INVALID_ARGUMENT',{report_path:prior});
 await call('docs',{class:'UnknownClassNameForTest'},'INVALID_ARGUMENT');
 await call('docs',{query:'physics',limit:800},'INVALID_ARGUMENT');
 check('refuse invalid query and input overwrite',true);
 if(process.env.GP_API_BASE){
  const delta=await call('api_diff',{before:process.env.GP_API_BASE,limit:15},undefined,{report_path:path.join(out,'classdb-changes.json')});
  r.actual={before:delta.before,current:delta.current,summary:delta.summary};
  check('cross-release API comparison',delta.count>0&&delta.summary.added>0&&delta.before!==delta.current);
 }
 r.ok=true;
}catch(e){r.error=e.stack;r.details=e.details;process.exitCode=1}
finally{await c.close();report('docs',r);console.log(JSON.stringify(r))}
