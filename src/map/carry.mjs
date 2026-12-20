// DeNest engine, server side only: what the developer changed on a map that needs no code (names, descriptions, looks,
// folding, frames taken away, their own plain groups, notes, where blocks sit) is carried onto a new map of the same
// code. Blocks and groups are matched by the stable keys the engine gives them (the function a block stands for, a
// library call, a loop's or path's title), level by level from the top. Changes that ask for code (sketched steps,
// a group's kind changed) are not carried: their review threads follow them until the code has them.

const keyOf = n => n.key ?? (n.room ? 'unit:' + n.room : null);
const logicOf = level => level?.layers?.logic ?? null;

// Pairs of [old level, new level], the top level first, then each inner level opened by matching blocks.
export function levelPairs(prev, next) {
  const pairs = [['root', 'root']], seen = new Set(['root']);
  for (let i = 0; i < pairs.length; i++) {
    const [pk, nk] = pairs[i], a = logicOf(pk === 'root' ? prev : prev.subgraphs?.[pk]), b = logicOf(nk === 'root' ? next : next.subgraphs?.[nk]);
    if (!a || !b) continue;
    const old = new Map(a.nodes.filter(n => n.child && keyOf(n)).map(n => [keyOf(n), n.child]));
    for (const n of b.nodes) {
      const from = n.child && keyOf(n) && old.get(keyOf(n));
      if (from && prev.subgraphs?.[from] && next.subgraphs?.[n.child] && !seen.has(n.child)) { seen.add(n.child); pairs.push([from, n.child]); }
    }
  }
  return pairs;
}

// Two frames that share blocks while neither holds the other.
export const crosses = (a, b) => a.some(id => b.includes(id)) && !a.every(id => b.includes(id)) && !b.every(id => a.includes(id));

export function carryEdits(prev, next) {
  if (!prev || !next) return 0;
  let carried = 0;
  const levelMap = new Map();
  for (const [pk, nk] of levelPairs(prev, next)) {
    levelMap.set(pk, nk);
    const a = logicOf(pk === 'root' ? prev : prev.subgraphs[pk]), b = logicOf(nk === 'root' ? next : next.subgraphs[nk]);
    if (!a || !b) continue;
    const byKey = list => new Map(list.filter(x => x.key ?? keyOf(x)).map(x => [x.key ?? keyOf(x), x]));
    const newNodes = byKey(b.nodes), ids = new Map(), places = [];
    for (const old of a.nodes) {
      const n = keyOf(old) && newNodes.get(keyOf(old));
      if (!n || old.by === 'user') continue;
      ids.set(old.id, n.id);
      let changed = false;
      if (old.style) { n.style = old.style; changed = true; }
      if (old.whenName && old.when === n.when) { n.whenName = old.whenName; changed = true; }
      if (old.side) { n.side = true; changed = true; }
      if (old.renamedFrom != null && old.label !== n.label) { n.renamedFrom = n.label; n.label = old.label; if (old.namedBy) n.namedBy = old.namedBy; n.engine = { ...(n.engine ?? {}), named: true }; changed = true; }
      if (old.descEdited) { n.desc = old.desc; n.descEdited = true; changed = true; }
      if (old.brief) { n.brief = old.brief; changed = true; }
      if (old.blockNotes?.length) { n.blockNotes = old.blockNotes; changed = true; }
      if (old.moved && Number.isFinite(old.x) && Number.isFinite(old.y)) places.push([n, old]);
      if (changed) carried++;
    }
    // Where the developer put blocks, unless the new code made that spot someone else's: then this level keeps its
    // fresh layout, so no block hides another.
    if (places.length) {
      const at = new Map(places), box = n => { const p = at.get(n) ?? n; return { x: p.x ?? 0, y: p.y ?? 0, w: n.w ?? 210, h: n.h ?? 60 }; };
      const clash = places.some(([n]) => { const p = box(n); return b.nodes.some(o => { if (o === n) return false; const q = box(o); return p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h; }); });
      if (!clash) for (const [n, old] of places) { Object.assign(n, { x: old.x, y: old.y, moved: true }); carried++; }
    }
    // An arrow's look, by the blocks at its ends and what it carries.
    const edgeKey = (layer, e, map) => `${map ? map.get(e.from) ?? '' : e.from}>${map ? map.get(e.to) ?? '' : e.to}:${e.label ?? ''}`;
    const newEdges = new Map(b.edges.map(e => [edgeKey(b, e), e]));
    for (const old of a.edges) if (old.style && old.by !== 'user') { const e = newEdges.get(edgeKey(a, old, ids)); if (e) { e.style = old.style; carried++; } }
    // DeNest's groups: their look, name, description, folding and notes; taken away stays taken away.
    const newGroups = byKey(b.groups ?? []);
    for (const old of a.groups ?? []) {
      if (old.by === 'user' || old.by === 'agent') continue;
      // Maps made before groups had keys: the kind and title the engine gave the group.
      const g = newGroups.get(old.key ?? `group:${old.kindFrom ?? old.kind}:${old.renamedFrom ?? old.label}`);
      if (!g) continue;
      let changed = false;
      if (old.style) { g.style = old.style; changed = true; }
      if (old.folded) { g.folded = true; changed = true; }
      if (old.removed) { g.removed = true; changed = true; }
      if (old.renamedFrom != null && old.label !== g.label) { g.renamedFrom = g.label; g.label = old.label; if (old.namedBy) g.namedBy = old.namedBy; changed = true; }
      if (old.descEdited) { g.desc = old.desc; g.descEdited = true; changed = true; }
      if (old.blockNotes?.length) { g.blockNotes = old.blockNotes; changed = true; }
      if (changed) carried++;
    }
    // The developer's own plain groups, and the sections an agent made, with the blocks that are still there.
    for (const old of (a.groups ?? []).filter(g => (g.by === 'user' || g.by === 'agent') && (g.kind === 'plain' || g.kind === 'user'))) {
      const members = old.members.map(id => ids.get(id)).filter(Boolean);
      if (!members.length) continue;
      // A section that no longer fits the loops and paths of the new code goes; the steps stay.
      if (old.by === 'agent' && b.groups?.some(g => crosses(g.members, members))) continue;
      b.groups ??= [];
      let id = old.id;
      while ([...b.nodes, ...b.edges, ...b.groups].some(x => x.id === id)) id += 'k';
      b.groups.push({ ...old, id, members });
      carried++;
    }
  }
  // Flow frames: their look, name, description, notes; taken away stays taken away (matched by kind and title).
  for (const key of ['root', ...Object.keys(next.subgraphs ?? {})]) {
    const a = (key === 'root' ? prev : prev.subgraphs?.[key])?.layers?.flow, b = (key === 'root' ? next : next.subgraphs?.[key])?.layers?.flow;
    if (!a?.groups || !b?.groups) continue;
    const fresh = new Map(b.groups.map(g => [`${g.kind}:${g.label}`, g]));
    for (const old of a.groups) {
      const g = fresh.get(`${old.kind}:${old.renamedFrom ?? old.label}`);
      if (!g) continue;
      let changed = false;
      for (const field of ['style', 'removed', 'blockNotes']) if (old[field] != null) { g[field] = old[field]; changed = true; }
      if (old.renamedFrom != null) { g.renamedFrom = g.label; g.label = old.label; changed = true; }
      if (old.descEdited) { g.desc = old.desc; g.descEdited = true; changed = true; }
      if (changed) carried++;
    }
  }
  // Notes the developer put on the Logic layer, on levels that are still there.
  const taken = new Set((next.notes ?? []).map(note => note.id));
  for (const note of prev.notes ?? []) {
    if (note.layer !== 'logic' || taken.has(note.id) || !levelMap.has(note.level ?? 'root')) continue;
    next.notes = [...(next.notes ?? []), { ...note, level: levelMap.get(note.level ?? 'root'), pointers: [] }];
    carried++;
  }
  return carried;
}
