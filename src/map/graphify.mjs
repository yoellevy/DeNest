// Calls-only maps for languages DeNest does not read (Go, Java, Rust…), from the graph Graphify left in the project
// (graphify-out/graph.json). Graphify is never started from here: the file is read when it is there.
import { readFile, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';

export const graphFile = root => join(root, 'graphify-out', 'graph.json');
export const howToAdd = 'Graphify can give a calls-only map of them. Install it with "uv tool install graphifyy" or "pip install graphifyy" (double y), then run "graphify extract . --code-only" here with the environment variable GRAPHIFY_BACKEND=none, and make the map again.';
// What src/read reads itself, with ifs, loops and data: never drawn from here.
const ownFiles = /\.(?:[cm]?[jt]s|[jt]sx|py|gd)$/i;

// The functions and calls of the other languages, shaped like buildGraph's result but without its files: that is what
// makes a map calls only. Null without a graph.
const loaded = new Map();
export async function graphifyGraph(root) {
  const file = graphFile(root), info = await stat(file).catch(() => null);
  if (!info) return null;
  if (loaded.get(root)?.mtimeMs === info.mtimeMs) return loaded.get(root).graph;
  let data;
  try { data = JSON.parse(await readFile(file, 'utf8')); } catch { throw Error('graphify-out/graph.json could not be read. Run graphify extract again'); }
  if (data.graph?.schema_version !== 1 || !Array.isArray(data.nodes) || !Array.isArray(data.links)) throw Error('graphify-out/graph.json has a format this version of DeNest does not know');
  const line = item => Number(/^L(\d+)/.exec(item.source_location ?? '')?.[1] ?? 0);
  const nodes = new Map(data.nodes.filter(node => node._callable && node.source_file && !ownFiles.test(node.source_file)).map(node => [node.id, node]));
  const owner = new Map(data.links.filter(link => link.relation === 'method').map(link => [link.target, link.source]));
  const units = new Map(), edges = new Map(), incoming = new Map(), idOf = new Map(), clean = label => String(label).replace(/^\./, '').replace(/\(\)$/, '');
  for (const [key, node] of nodes) {
    const name = clean(node.label), path = node.source_file.replaceAll('\\', '/'), start = line(node), qname = nodes.has(owner.get(key)) ? `${clean(nodes.get(owner.get(key)).label)}.${name}` : name;
    let id = `${path}::${qname}`;
    for (let n = 1; units.has(id); n++) id = `${path}::${qname}#${n}`;
    units.set(id, { id, name, qname, kind: node._callable_class ? 'class' : owner.has(key) ? 'method' : 'function', path, start, end: start });
    edges.set(id, []); incoming.set(id, []); idOf.set(key, id);
  }
  // Graphify gives where a function starts; it ends before the next one in its file.
  const byFile = new Map();
  for (const unit of units.values()) byFile.set(unit.path, [...(byFile.get(unit.path) ?? []), unit]);
  for (const list of byFile.values()) list.sort((a, b) => a.start - b.start).forEach((unit, i) => { unit.end = Math.max(unit.start, (list[i + 1]?.start ?? unit.start + 30) - 1); });
  for (const link of data.links) {
    const from = idOf.get(link.source), to = idOf.get(link.target);
    if (link.relation !== 'calls' || !from || !to || from === to || edges.get(from).some(edge => edge.to === to)) continue;
    const edge = { from, to, ref: `${units.get(from).path}:${line(link) || units.get(from).start}`, confidence: link.confidence === 'EXTRACTED' ? 'proven' : 'likely' };
    edges.get(from).push(edge); incoming.get(to).push(edge);
  }
  const graph = { units, edges, incoming, stale: [], languages: [...new Set([...byFile.keys()].map(path => extname(path).slice(1)))] };
  loaded.set(root, { mtimeMs: info.mtimeMs, graph });
  return graph;
}

// Whether any source file it covers changed after Graphify wrote its graph.
export async function outdated(root, graph) {
  const written = (await stat(graphFile(root))).mtimeMs, paths = new Set([...graph.units.values()].map(unit => unit.path));
  for (const path of paths) { const info = await stat(join(root, path)).catch(() => null); if (!info || info.mtimeMs > written) return true; }
  return false;
}
