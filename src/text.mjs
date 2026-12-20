// Maps and canvas requests as short text for the agent: block IDs, data in and out, and path:line. Never code.
import { baseOf, findNode } from './map/maps.mjs';
import { newNotes } from './server/store.mjs';

// A map level by level: Logic where a level has it, else Calls (an overview, or a language with calls only).
export const mapText = (graph, only) => [logicText(graph, only), callsText(graph, only)].filter(Boolean).join('\n');

function logicText(graph, only) {
  const levels = [['root', graph], ...Object.entries(graph.subgraphs ?? {})].filter(([key, level]) => (!only || key === only) && level.layers?.logic);
  return levels.map(([key, level]) => {
    const logic = level.layers.logic, name = id => logic.nodes.find(n => n.id === id)?.label ?? id;
    const frames = new Map();
    const mark = { loop: '↻', branch: '⑂', path: '→', together: '∥', try: '⚠' };
    for (const group of (logic.groups ?? []).filter(g => !g.removed)) for (const id of group.members)
      frames.set(id, [...(frames.get(id) ?? []), `${mark[group.kind] && !group.label.startsWith(mark[group.kind]) ? mark[group.kind] + ' ' : ''}${group.label}${group.folded ? ' (folded)' : ''}${group.by === 'user' ? ' (developer\'s group)' : ''}`]);
    const groups = (logic.groups ?? []).filter(g => !g.removed).map(g => `  ${g.id} frame "${g.label}"${g.by === 'agent' ? ' (section)' : ''}: ${g.members.join(', ')}`);
    const order = [...logic.nodes].sort((a, b) => (a.x ?? 0) - (b.x ?? 0) || (a.y ?? 0) - (b.y ?? 0));
    return [`[${key}]${logic.notShown?.length ? ' (not drawn: ' + logic.notShown.slice(0, 8).join(', ') + ')' : ''}`, ...order.map(n => {
      const ins = logic.edges.filter(e => e.to === n.id && e.from !== n.id).map(e => `${e.label || (e.kind === 'order' ? 'after' : '·')} ← ${name(e.from)}`);
      const outs = logic.edges.filter(e => e.from === n.id && e.to !== n.id).map(e => `${e.label || ({ fail: 'fails', order: 'then' }[e.kind] ?? '·')} → ${name(e.to)}`);
      const around = logic.edges.filter(e => e.from === n.id && e.to === n.id).map(e => e.label);
      const kind = n.by === 'user' ? "developer's sketch" : n.removed ? 'marked to remove' : { input: 'in', portal: n.portal === 'in' ? 'from one level up' : 'to one level up', result: 'result', error: 'error end', region: 'part', library: 'library', component: 'object call', store: 'stored' }[n.kind];
      return `  ${n.id} ${n.label}${n.namedBy === 'agent' ? ` = ${n.renamedFrom}` : ''}${kind ? ` (${kind})` : ''}${n.side ? ' (side detail)' : ''}${n.fixed ? ' (added by you)' : ''}${n.drafted ? ` (from instructions${n.stale ? ', no longer in the file' : ''})` : ''}${n.runs ? ` runs ${n.runs}` : ''}${n.diff ? ` <${n.diff === 'inside' ? 'changed inside' : n.diff}${n.diffNote ? ': ' + n.diffNote : ''}>` : ''}${n.child ? ' ▸ ' + n.child : ''}${n.when ? ` [${n.when}]` : ''}${n.ref ? ' @ ' + n.ref : ''}${n.told ? ` (told by ${n.told.from === 'developer' ? 'the developer' : 'an agent'}, ${n.told.checked ? 'checked' : 'not confirmed'}; fact ${n.told.id})` : ''}${frames.has(n.id) ? ` {${frames.get(n.id).join(' / ')}}` : ''}` +
        `${ins.length ? ' | in: ' + ins.join('; ') : ''}${outs.length ? ' | out: ' + outs.join('; ') : ''}${around.length ? ' | goes around again: ' + around.join(', ') : ''}`;
    }), ...groups].join('\n');
  }).join('\n');
}

function sketchLines(sketch) {
  if (!sketch) return [];
  const data = value => value ? `"${value}"` : 'data';
  return [
    ...(sketch.added ?? []).map(item => `  add a step "${item.label}"${item.desc ? ` (${item.desc})` : ''}${item.takes?.length ? ' taking ' + item.takes.map(t => `${data(t.data)} from ${t.from}`).join(', ') : ''}${item.gives?.length ? ' and giving ' + item.gives.map(g => `${data(g.data)} to ${g.to}`).join(', ') : ''}`),
    ...(sketch.connected ?? []).map(item => `  pass ${data(item.data)} from ${item.from} to ${item.to}`),
    ...(sketch.removed ?? []).map(item => `  remove the ${item.kind === 'block' ? 'step' : 'data flow'} ${item.label}`),
    ...(sketch.kinds ?? []).map(item => `  make ${item.members.map(m => m.label).slice(0, 4).join(', ')} ${({ loop: 'repeat', branch: 'choose one path (either / or)', path: 'one path', together: 'run together', try: 'be tried, with a fallback if they fail', plain: 'a plain group' })[item.to] ?? item.to}${item.from ? ` (now: ${item.from})` : ''}${item.desc ? ': ' + item.desc : ''}`),
  ];
}

function callsText(graph, only) {
  const levels = [['root', graph], ...Object.entries(graph.subgraphs ?? {})].filter(([key, level]) => (!only || key === only) && !level.layers?.logic && level.nodes?.length);
  return levels.map(([key, level]) => [`[${key}]`, ...level.nodes.map(n => {
    const calls = level.edges.filter(e => e.from === n.id).map(e => level.nodes.find(o => o.id === e.to)?.label);
    return `  ${n.id} ${n.label}${n.child ? ' ▸ ' + n.child : ''}${n.ref ? ' @ ' + n.ref : ''}${calls.length ? ' | calls: ' + calls.join(', ') : ''}`;
  })].join('\n')).join('\n');
}

// One canvas request: what was asked, and where in the code each block it touches is.
export function requestText(request, docs) {
  const { graph, brief } = request, lines = [];
  const at = id => { const node = findNode(graph, id); return node && `  - ${node.label} [${node.id}]${node.ref ? ' → ' + node.ref : ''}`; };
  if (request.type === 'explain') {
    const node = findNode(graph, request.nodeId);
    lines.push(`Request ${request.id} on map "${request.title}" (${request.map}): a question about the map, not a code change. ${request.text ? `The developer says the map is wrong here: "${request.text}"` : 'The developer asks what runs here.'}`, at(request.nodeId));
    if (node?.call) lines.push(`  - the call ${node.call.name} in ${node.call.in.split('::').at(-1)} at ${node.call.in.split('::')[0]}:${node.call.line}`);
    lines.push(`  Read the code there and answer with: denest correct --request ${request.id} --block ${request.nodeId} --runs <Class.method> --evidence <path:line>${request.text ? ' --said "<their words>"' : ''}`,
      `  If the code shows the map is right: denest done ${request.id} --note "<why>". Change no code.`);
    return lines.filter(Boolean).join('\n');
  }
  const fresh = newNotes(docs, baseOf(request.map), request), sketch = brief?.sketch ?? {};
  const notes = (brief?.notes ?? []).filter(note => fresh.has(note.id)), blockNotes = (brief?.blockNotes ?? []).filter(note => fresh.has(note.id));
  const ids = new Set([...(sketch.added ?? []).flatMap(item => [...item.takes.map(t => t.fromId), ...item.gives.map(g => g.toId)]), ...(sketch.connected ?? []).flatMap(item => [item.fromId, item.toId]),
    ...(sketch.removed ?? []).flatMap(item => item.kind === 'block' ? [item.id] : [item.fromId, item.toId]), ...(sketch.kinds ?? []).flatMap(item => item.members.map(member => member.id)),
    ...blockNotes.map(note => note.nodeId), ...notes.flatMap(note => note.targets.map(target => target.id))]);
  const items = (list, word) => (list ?? []).map(item => `  ${word} ${item.kind} "${item.label}" on the Calls layer`);
  lines.push(`Request ${request.id} on map "${request.title}" (${request.map}): ${request.graph?.engine?.mode === 'draft' ? `change the instructions in ${request.graph.engine.sources.join(', ')} so they say this.` : 'change the code so it does this.'}`, ...sketchLines(sketch),
    ...items(brief?.added, 'add'), ...items(brief?.changed, 'change'), ...items(brief?.removed, 'remove'),
    ...notes.map(note => `  note: ${note.text}`), ...blockNotes.map(note => `  note on ${note.label}: ${note.text}`));
  const places = [...ids].map(at).filter(Boolean);
  if (places.length) lines.push(`  Where this is${request.graph?.engine?.mode === 'draft' ? '' : ' in the code'}:`, ...places);
  lines.push(request.graph?.engine?.mode === 'draft' ? `  When the file is changed: denest draft --request ${request.id} --note "<one sentence>", with the whole flow again and the same ids for steps that stay` : `  When the code is changed and checked: denest done ${request.id} --note "<one sentence>"`);
  return lines.join('\n');
}
