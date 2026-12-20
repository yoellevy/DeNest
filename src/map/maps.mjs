// Reading the saved documents: which maps there are, their current version, and what waits for the agent.
import { getLevel, levelKeys } from '../canvas/graph.js';

export const fail = (message, status = 422) => { throw Object.assign(Error(message), { status }); };
export const baseOf = id => id === 'main' ? '' : `pipelines/${id}/`;
export const levels = graph => levelKeys(graph).map(key => getLevel(graph, key));
export const layerNodes = level => [...(level.nodes ?? []), ...Object.values(level.layers ?? {}).flatMap(layer => layer?.nodes ?? [])];
export const unitOf = node => node.room ?? node.engine?.unit ?? null;
export const findNode = (graph, id) => levels(graph).flatMap(layerNodes).find(node => node.id === id) ?? null;
export const currentGraph = (docs, id) => docs[`${baseOf(id)}graphs/${docs[baseOf(id) + 'meta/main']?.currentVersion}`] ?? null;

export const listMaps = docs => Object.entries(docs).filter(([path, item]) => /^pipelines\/[\w-]+$/.test(path) && !item.deleted)
  .map(([path, item]) => ({ id: path.slice(10), title: item.title, at: item.createdAt ?? 0 })).sort((a, b) => b.at - a.at);
// The map a command means: its ID, its title, or the newest.
export function pickMap(docs, wanted) {
  const maps = listMaps(docs), same = maps.find(item => item.id === wanted) ?? maps.find(item => item.title === wanted);
  if (wanted && !same) fail(`There is no map "${wanted}". Maps: ${maps.map(item => `${item.title} (${item.id})`).join(', ') || 'none yet'}`);
  if (!maps.length) fail('This project has no maps yet. Make one with: denest map "<what>"');
  return same?.id ?? maps[0].id;
}

// Requests the developer sent from the canvas that the agent has not handled.
export function pendingRequests(docs) {
  return listMaps(docs).flatMap(item => {
    const base = baseOf(item.id);
    return Object.entries(docs).filter(([path, event]) => path.startsWith(base + 'events/') && !event.handled && ['send', 'explain'].includes(event.type))
      .sort((a, b) => a[1].at - b[1].at).map(([path, event]) => ({ ...event, id: path.split('/').at(-1), map: item.id, title: item.title, graph: docs[base + 'graphs/' + event.version] ?? currentGraph(docs, item.id) }));
  });
}

// Plain names the agent gave functions (denest name), shown on every map. Code names are the default and stay in ref.
export function applyNames(graph, names = {}) {
  for (const node of levels(graph).flatMap(layerNodes)) {
    const name = names[unitOf(node)];
    if (!name || node.renamedFrom || /^create /.test(node.label)) continue;
    node.label = (name.label + (/ \([^()]+\)$/.exec(node.label)?.[0] ?? '')).slice(0, 60);
    if (name.desc && !node.descEdited) node.desc = name.desc;
  }
  // Dotted ends name the block one level up that they lead to; stand-ins the block they stand for.
  for (const level of levels(graph)) {
    for (const node of level.layers?.logic?.nodes ?? []) {
      if (!node.portal || !node.link) continue;
      const target = getLevel(graph, node.link.level)?.layers?.logic?.nodes.find(item => item.id === node.link.node);
      if (!target || !(names[unitOf(target)] || target.renamedFrom)) continue;
      if (node.portal === 'in' && node.data) node.from = target.label;
      else node.label = (node.portal === 'in' ? '← ' + target.label : target.label + ' ↗').slice(0, 60);
    }
    for (const node of level.nodes ?? []) if (node.link && !node.link.pipeline) { const target = findNode(graph, node.link.node); if (target && (names[unitOf(target)] || target.renamedFrom)) node.label = target.label; }
  }
  return graph;
}
