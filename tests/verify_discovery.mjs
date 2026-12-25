import fs from 'node:fs';
import assert from 'node:assert/strict';
import {Client,until} from './testkit.mjs';
import {inventory} from '../lib/access.mjs';
import {commands} from '../lib/commands.mjs';
import {root} from '../lib/config.mjs';
import {tools} from '../lib/toolbox.mjs';
import {toolsets} from '../lib/toolsets.mjs';

const contract = JSON.parse(fs.readFileSync(new URL('./contract-v3.json', import.meta.url)));
const ordered = array => array.slice().sort();
const noUnknown = e => e.code === -32602;
const refresh = c => c.notifications.filter(n => n.method==='notifications/tools/list_changed').length;

function compareCommands(baseline, current) {
  for (const [command,fields] of Object.entries(baseline)) {
    assert(Object.hasOwn(current,command),command);
    const names = current[command].split(' ');
    const prior = fields.split(' ');
    for(const key of prior) if (key) assert(names.includes(key),command+' lost '+key);
    for(const key of names) if (key.startsWith('!')) assert(prior.includes(key),command+' requires '+key);
  }
}

function compatible(baseline, received) {
  for(const {name,schema,routes} of baseline) {
    const now = received.find(x => x.name===name)?.inputSchema;
    assert(now, name);
    assert.equal(now.type,schema.type);
    assert.deepEqual(ordered(now.required),ordered(schema.required),name);
    assert.equal(now.additionalProperties,schema.additionalProperties,name);
    for (const [key,prop] of Object.entries(schema.properties)) {
      const field = now.properties[key];
      assert(field,name+' lost '+key);
      if (prop.enum) {
        for (const op of prop.enum) assert(field.enum?.includes(op),name+' lost '+op);
      }
      const withoutEnum = ({description,enum:choices,...rest}) => rest;
      assert.deepEqual(withoutEnum(field),withoutEnum(prop),name+'.'+key);
      if (!prop.enum) assert(!field.enum,name+' restricted '+key);
    }
    for(const [op,route] of Object.entries(routes)) {
      assert.equal(tools.get(name).route(op ? {op} : {}),route);
    }
  }
}

export async function verifyDiscovery(check) {
  const size = t => Buffer.byteLength(JSON.stringify(t));
  const full = inventory('full');
  const summary = {contract:contract.version,fullBytes:size(full)};
  compareCommands(contract.cli, commands);
  compatible(contract.tools,full);
  check('CLI fields and MCP inputs and routes match the released contract',true);
  const broken = structuredClone(full);
  delete broken[0].inputSchema.properties.project_path;
  assert.throws(()=>compatible(contract.tools,broken),/lost project_path/);
  assert.throws(()=>compareCommands(contract.cli,{...commands,'runtime.step':commands['runtime.step']+' !new_field'}),/requires/);
  assert.throws(()=>toolsets(inventory('read'),'blender'),/groups/);
  check('removed fields, new mandatory CLI fields and unavailable profiles detected',true);
  const newClient = (profile,initial) => new Client(root,{GP_PROFILE:profile,GP_TOOLSETS:initial,GP_EXTENSION_PROJECT:'',GP_SEARCH_METRICS:'memory'});
  const a = newClient('full','core'), b = newClient('full','core,code');
  try {
    const init = await a.init();
    await b.init('2024-11-05');
    const before = (await a.request('tools/list')).tools;
    summary.coreBytes = size(before);
    check('compact inventory and native read/stop remain available',
      init.capabilities.tools.listChanged && summary.coreBytes < summary.fullBytes/3 &&
      before.map(t=>t.name).join(',')==='godot_toolsets,godot_doctor,godot_runtime_stop,godot_runtime_inspect');
    await assert.rejects(a.raw('project',{op:'catalog'}),noUnknown);
    const original = await a.call('toolsets');
    const list = await a.call('toolsets',{op:'enable',groups:['project','blender','world']});
    await until(()=>refresh(a)===1,3000);
    const catalog = (await a.request('tools/list')).tools;
    check('refresh notification, discovery and dispatch agree',
      list.changed && original.active.length===1 && list.tools===catalog.length &&
      catalog.some(t=>t.name==='godot_blender') && (await a.call('project',{op:'catalog'})).version==='3.1.0');
    const shown=async q=>a.call('project',{op:'catalog',options:{query:q,limit:2,schema:true}});
    const available=await shown('blender.compare'),hidden=await shown('qa.trace');
    check('Catalog search follows connection toolset',available.items[0].route==='blender.compare'&&available.items[0].args.properties.options.oneOf.length===2&&
     !hidden.items.some(x=>x.route==='qa.trace')&&available.available===hidden.available&&available.available<202);
    const grouped=async (c,options={},error)=>c.call('project',{op:'catalog',options},error);
    const firstGroups=(await grouped(a)).options;
    const filtered=await grouped(a,{query:'qa.trace',stats:true});
    check('Fallback reports filtered scope without enumerating disabled tools',
      filtered.recovery.reason==='toolset_scope'&&filtered.scope.toolsets_filtered&&filtered.quality.queries>0&&
      !JSON.stringify(filtered).includes('qa.trace'));
    const initialIndex=(await grouped(a,{query:'',limit:1})).route_index;
    check('One-page index follows initial toolsets',initialIndex.length===available.available&&
       initialIndex.includes('blender.compare')&&!initialIndex.includes('qa.trace'));
    assert.deepEqual(ordered(Object.keys(firstGroups)),['blender','project','world']);
    await grouped(a,{group:'qa'},'INVALID_ARGUMENT');
    await grouped(a,{group:['world']},'INVALID_ARGUMENT');
    await grouped(a,{qurey:'route'},'INVALID_ARGUMENT');
    check('Hidden groups and invalid filters cannot return the unscoped menu',
      (await grouped(a,{group:'world'})).options.route===firstGroups.world.route);
    const other = await b.raw('toolsets');
    check('legacy negotiation and connection-local state',
      !other.structuredContent && JSON.parse(other.content[0].text).active.includes('code') &&
      !(await b.request('tools/list')).tools.some(t=>t.name==='godot_blender') && refresh(b)===0);
    await a.call('toolsets',{op:'enable',groups:['world']});
    for (const args of [
      {op:'replace',groups:['project','missing']},{op:'disable',groups:['core']},
      {op:'enable',groups:['code','code']},{op:'replace'},{op:'list',extra:true},{op:'disable',groups:[]}
    ]) await a.call('toolsets',args,'INVALID_ARGUMENT');
    check('invalid and redundant changes preserve selection and do not notify',
       refresh(a)===1 && (await a.call('toolsets')).tools===catalog.length);
    await a.call('toolsets',{op:'replace',groups:Object.keys(list.available)});
    const expanded = (await a.request('tools/list')).tools.filter(t=>t.name!=='godot_toolsets');
    compatible(contract.tools,expanded);
    check('expanded compact tools match the standard inventory',expanded.length===full.length && refresh(a)===2);
    const counterCheck=await grouped(a,{query:'',stats:true,limit:1});
    check('A changed scope starts fresh search counters and discards the filtered flag',
      !counterCheck.scope.toolsets_filtered&&counterCheck.quality.queries===0);
    const refreshed=await shown('qa.trace');
    const expandedIndex=counterCheck.route_index;
    check('Search and group views reflect enabled tools immediately',
      refreshed.items[0].route==='qa.trace'&&!!(await grouped(a,{group:'qa'})).options.trace&&expandedIndex.includes('qa.trace'));
    await a.call('toolsets',{op:'disable',groups:['project']});
    await assert.rejects(a.raw('project',{op:'catalog'}),noUnknown);
    await a.call('toolsets',{op:'replace',groups:[]});
    await until(()=>refresh(a)>=4,3000);
    check('disabled tools rejected and core recoverable',refresh(a)===4 &&
      (await a.request('tools/list')).tools.length===before.length);
  } finally {await Promise.all([a.close(),b.close()]);}
  for (const profile of ['read','play']) {
    const c = newClient(profile,'*');
    try {
      await c.init();
      const list = (await c.request('tools/list')).tools.slice(1);
      assert.deepEqual(list,inventory(profile));
      const menu=(await c.call('project',{op:'catalog'})).options;
      for(const [name,ops] of Object.entries(menu)){
        const allowed=list.find(spec=>spec.name==='godot_'+name).inputSchema.properties.op.enum;
        assert.deepEqual(ordered(Object.keys(ops).filter(k=>k!=='summary')),ordered(allowed));
      }
      await c.call('project',{op:'catalog',options:{group:'blender'}},'INVALID_ARGUMENT');
      check(profile+' group contracts match visible operations',!!menu.project.inspect&&!menu.project.batch&&!menu.blender);
      for(const route of ['project.index','project.impact','project.analyze','project.audit','workshop.shortcuts']){
        const [g,verb]=route.split('.');
        const item=(await c.call('project',{op:'catalog',options:{query:route,limit:1,schema:true}})).items[0];
        assert.equal(item.description,menu[g][verb]);
        assert.equal(item.args.properties.options.description,item.description);
        assert.doesNotMatch(item.description,/engine_dependencies|report_path|apply\?|events\?/);
      }
      check(profile+' grouped and searchable descriptions agree on permitted options',true);
      await c.call('toolsets',{op:'enable',groups:['blender']},'INVALID_ARGUMENT');
      await assert.rejects(c.raw('runtime_launch'),noUnknown);
      await c.call('runtime_inspect',{op:'set_prop'},'FORBIDDEN');
      check(profile+' profile cannot activate more capabilities',refresh(c)===0);
    } finally {await c.close();}
  }
  return summary;
}
