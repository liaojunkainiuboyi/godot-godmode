// This process owns one stdio session. Never persist or share a client's
// working set. Access profiles apply before selection and again on dispatch.
import { invalid } from './config.mjs';

const manager = 'godot_toolsets';
function groupFor(name) {
  if (['godot_doctor','godot_runtime_inspect','godot_runtime_stop'].includes(name)) return 'core';
  if (name.startsWith('godot_custom_')) return 'extensions';
  if (name === 'godot_script_check' || name === 'godot_lsp_dap') return 'code';
  return name.slice('godot_'.length).split('_')[0];
}

export function toolsets(visible, initial) {
  // Runtime inspection is pinned as the native host can read directly from
  // a live session. Keep stop available even after hiding the launch group.
  const groups = new Map([['core', [manager]]]);
  const route = new Map();
  for (const spec of visible) {
    const group = groupFor(spec.name);
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(spec.name);
    route.set(spec.name, group);
  }
  const names = [...groups.keys()];
  const spec = {
    name: manager,
    description: 'Discover tool groups, enable or hide them only on this MCP connection. Core stays active. Refresh tools/list after a change. Cannot grant permissions.',
    inputSchema: {
      type:'object', additionalProperties:false,
      properties:{
        op:{type:'string',enum:['list','enable','disable','replace'],default:'list'},
        groups:{type:'array',items:{type:'string',enum:names},uniqueItems:true,maxItems:names.length},
        timeout:{type:'integer',minimum:1},project_path:{type:'string'}
      }
    },
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false}
  };
  const check = selection => {
    if (!Array.isArray(selection) || new Set(selection).size !== selection.length ||
        selection.some(g => !groups.has(g))) invalid('Choose unique available groups: ' + names.join(', '));
  };
  const requested = initial === '*' ? names : initial.split(',').map(s => s.trim());
  check(requested);
  let active = new Set(['core', ...requested]);
  const allowed = name => active.has(route.get(name));
  const list = () => [spec, ...visible.filter(t => allowed(t.name))];
  function change(input) {
    const {op = 'list', groups: selected = []} = input;
    if (Object.keys(input).some(k => !Object.hasOwn(spec.inputSchema.properties, k)) ||
        !spec.inputSchema.properties.op.enum.includes(op)) invalid('Invalid toolset operation or option');
    if (Object.hasOwn(input, 'project_path') && typeof input.project_path !== 'string' ||
        Object.hasOwn(input, 'timeout') && (!Number.isSafeInteger(input.timeout) || input.timeout < 1)) {
      invalid('Expected a path string and positive integer timeout');
    }
    check(selected);
    if (op === 'list' ? selected.length : !Object.hasOwn(input, 'groups') || (op !== 'replace' && !selected.length)) {
      invalid('Use list without groups, or specify groups to change selection');
    }
    if (op === 'disable' && selected.includes('core')) invalid('Core tools stay active');
    const next = new Set(op === 'replace' ? ['core'] : active);
    for (const group of selected) {
      if (op === 'disable') next.delete(group);
      else next.add(group);
    }
    const changed = names.some(g => active.has(g) !== next.has(g));
    active = next;
    return {ok:true,contract_version:1,changed,active:names.filter(g => active.has(g)),
      available:Object.fromEntries(groups),tools:list().length};
  }
  return {manager, allowed, list, change};
}
