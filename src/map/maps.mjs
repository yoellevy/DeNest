// Reading the saved documents: which maps there are, their current version, and what waits for the agent.
import { getLevel, levelKeys } from '../canvas/graph.js';

export const fail = (message, status = 422) => { throw Object.assign(Error(message), { status }); };
export const baseOf = id => id === 'main' ? '' : `pipelines/${id}/`;
export const levels = graph => levelKeys(graph).map(key => getLevel(graph, key));
export const layerNodes = level => [...(level.nodes ?? []), ...Object.values(level.layers ?? {}).flatMap(layer => layer?.nodes ?? [])];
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
