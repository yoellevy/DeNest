// What looks wrong or unfinished on a map, for the agent to compare with the code before the developer sees it.
// Only what the map itself shows: whether the code agrees is for the agent to read.
import { getLevel } from '../canvas/graph.js';

const ends = new Set(['result', 'error']), outside = new Set(['input', 'portal', 'result', 'error', 'store']);
const isEnd = n => ends.has(n.kind) || (n.kind === 'portal' && n.portal === 'out');

export function checkLevel(layer) {
  const flow = [], unknown = [], steps = layer.nodes.filter(n => !outside.has(n.kind) && n.by !== 'user' && !n.removed), say = n => `${n.id} "${n.label}"`;
  const edges = layer.edges.filter(e => !e.removed), next = id => edges.filter(e => e.from === id && e.kind !== 'loop').map(e => e.to);
  const reaches = new Set(layer.nodes.filter(isEnd).map(n => n.id));
  if (!reaches.size) flow.push('The flow has no end: no result, and no error end');
  for (let grown = true; grown;) {
    grown = false;
    for (const n of layer.nodes) if (!reaches.has(n.id) && next(n.id).some(id => reaches.has(id))) { reaches.add(n.id); grown = true; }
  }
  const lost = steps.filter(n => !n.side && !reaches.has(n.id) && layer.nodes.some(isEnd)), alone = steps.filter(n => !n.side && !edges.some(e => e.to === n.id && e.from !== n.id));
  if (lost.length) flow.push(`These lead to no end: ${lost.map(say).join(', ')}`);
  if (alone.length > 1) flow.push(`Nothing leads to these, and a flow has one first step: ${alone.map(say).join(', ')}`);
  const loose = layer.nodes.filter(n => isEnd(n) && !edges.some(e => e.to === n.id));
  if (loose.length && steps.length) flow.push(`No arrow reaches these ends: ${loose.map(say).join(', ')}`);
  for (const n of steps) {
    const at = n.call ? ` at ${n.call.in.split('::')[0]}:${n.call.line}` : '';
    if (!n.fixed && n.kind === 'component') unknown.push(`${say(n)}${at}: DeNest does not know what this runs`);
    else if (!n.fixed && n.uncertain && n.group !== 'choice') unknown.push(`${say(n)}${at}: a likely match, not a sure one`);
    if (/…/.test(n.when ?? '') && !n.whenName) unknown.push(`${say(n)}: its condition could not be read (${n.when})`);
  }
  for (const g of layer.groups ?? []) if (/…/.test(g.label) && !g.removed) unknown.push(`${g.id} "${g.label}": its condition could not be read`);
  if (layer.notShown?.length) unknown.push(`Left out as not part of the story: ${layer.notShown.slice(0, 12).join(', ')}`);
  return { flow, unknown, silent: steps.filter(n => !n.descEdited && !n.fixed && !n.side) };
}

// Lines for the agent. source: the code this level stands for, as path:from-to.
export function checkText(graph, key = 'root', source = null) {
  const layer = getLevel(graph, key)?.layers?.logic;
  if (!layer) return '';
  const { flow, unknown, silent } = checkLevel(layer), done = graph.engine?.reviewed && key === 'root';
  return [`Check of [${key}]${done ? ': compared with the code' + (graph.engine.reviewed.note ? ` (${graph.engine.reviewed.note})` : '') : source ? `: compare it with ${source}, line by line, before you show it` : ''}`,
    ...flow.map(text => `  ! ${text}`), ...unknown.map(text => `  ? ${text}`),
    ...(silent.length ? [`  Not explained yet: ${silent.map(n => n.id).join(', ')}`] : []),
    ...(!flow.length && !unknown.length && !silent.length ? ['  Nothing stands out'] : []),
    ...(done ? [] : ['  Wrong or missing: denest fix. Not sure what a call runs: denest correct. Right as it is: denest check --ok'])].join('\n');
}
