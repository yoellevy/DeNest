// DeNest engine, server side only: the Flow layer of a floor. What a function does in order (steps, either/or forks,
// repeats, error paths, work for later), drawn from the function's shape (recorded by the reader) and the calls the
// resolver already followed. Boxes for the same function share its unit (the "room") with the Calls layer.

// Library calls that are plumbing, not steps worth a box (tensor creation, no_grad, progress bars, paths…).
export const plumbing = new Set(('no_grad inference_mode enable_grad tensor zeros ones zeros_like ones_like empty full cat stack concat concatenate device dtype ' +
  'arange linspace from_numpy is_available manual_seed seed getenv environ join exists makedirs isfile isdir listdir dirname basename ' +
  'tqdm trange print format repeat chunk split clamp clip where sqrt exp log abs maximum minimum array asarray astype float32 ' +
  'deepcopy copy warn warning info debug error time perf_counter sleep isinstance len range min max sum list dict tuple set ' +
  'synchronize empty_cache get_rank barrier').split(' '));
export const lastName = target => String(target ?? '').replace(/^local:/, '').split('#').at(-1).split('.').at(-1).replace(/\(\)$/, '');
export const shown = target => String(target ?? '').replace(/^local:/, '').replace(/^py:([^#]*)#/, (_, module) => module.split('.').at(-1) + '.').replace(/^this\./, 'self.');

export function flowFloor(graph, rootId, { builder, label, maxBoxes, skip, depth = 0, floors, callsFloor, budget }) {
  const root = graph.units.get(rootId), info = root && graph.files?.get(root.path);
  const shape = info?.facts.shapes?.[root?.symbol];
  if (!shape) return null;
  const level = { nodes: [], edges: [], groups: [] };
  const node = (fields) => { const id = builder.nodeId(); level.nodes.push({ id, kind: 'step', desc: '', ...fields, label: String(fields.label).slice(0, 60) }); return id; };
  const edge = (from, to, fields = {}) => { if (from && to && from !== to && !level.edges.some(e => e.from === from && e.to === to)) level.edges.push({ id: builder.edgeId(), from, to, label: '', kind: 'then', ...fields }); };
  const start = node({ label: label(root), kind: 'source', room: rootId, ref: `${root.path}:${root.start}`, engine: { unit: rootId }, desc: `What ${root.qname} does, in order.` });

  // A step for one call: a room (function) when the resolver followed it, a library or "not followed" box when it
  // could not, nothing for plumbing.
  // keep: a call that runs other steps inside it (write(() => …)) is always shown, however small.
  const callStep = (index, keep = false) => {
    const call = info.calls?.get(index);
    if (!call) return null;
    const targets = call.to.filter(id => id !== rootId && (keep || !skip.has(id)));
    if (call.to.length && !targets.length) return null;
    if (targets.length) {
      const target = graph.units.get(targets[0]), likely = call.confidence !== 'proven' || targets.length > 1;
      const name = target.name === '__init__' || target.name === 'constructor' ? 'create ' + (target.qname.split('.').at(-2) ?? target.name) : label(target);
      const id = node({ label: name + (targets.length > 1 ? ` (or ${targets.length - 1} more)` : ''), room: targets[0], ref: `${target.path}:${target.start}`,
        engine: { unit: targets[0] }, ...(likely ? { uncertain: true } : {}),
        desc: targets.length > 1 ? 'One of these, depending on the object passed in or the config: ' + targets.map(t => graph.units.get(t).qname).join(', ') : likely ? `Probably ${target.qname} (matched by name).` : `Runs ${target.qname}.` });
      attachFloor(id, targets[0]);
      return id;
    }
    const kind = call.missing ?? 'noise';
    if (kind === 'noise' || plumbing.has(lastName(call.target))) return null;
    if (kind.startsWith('library:')) return node({ label: shown(call.target), kind: 'model', library: kind.slice(8), desc: `Hands work to ${kind.slice(8)}.` });
    return node({ label: shown(call.target), kind: 'model', uncertain: true, desc: 'DeNest could not follow this call (an object it could not resolve).' });
  };
  // The inside of a step: the same floor Calls has for that function when there is one, otherwise a Flow-only floor.
  const attachFloor = (id, unitId) => {
    const shared = callsFloor(unitId);
    if (shared) { level.nodes.at(-1).child = shared; return; }
    const unit = graph.units.get(unitId), steps = graph.files?.get(unit.path)?.facts.shapes?.[unit.symbol];
    if (!steps || !countCalls(steps)) return;
    if (depth > 0 && budget.floors > 0) {
      budget.floors--;
      const before = new Set(Object.keys(floors));
      const inner = flowFloor(graph, unitId, { builder, label, maxBoxes, skip, depth: depth - 1, floors, callsFloor, budget });
      // An inside too small to keep takes the floors it built with it.
      if (!(inner && inner.nodes.length > 2)) for (const k of Object.keys(floors)) if (!before.has(k)) delete floors[k];
      if (inner && inner.nodes.length > 2) {
        level.nodes.at(-1).child = 'sub:' + id;
        floors['sub:' + id] = { nodes: [], edges: [], groups: [], layers: { flow: inner }, flowOnly: true };
        return;
      }
    }
    level.nodes.at(-1).expandable = true;
  };

  // Each piece gives its first box and the boxes the next step continues from (none after a return).
  const seq = (items, top = false) => {
    let entry = null, exits = [], pieces = [], skipping = [];
    for (const item of items) {
      const before = level.nodes.length, piece = one(item);
      if (!piece) continue;
      pieces.push({ ids: level.nodes.slice(before).map(n => n.id), inner: piece.inner ?? null });
      if (!entry) entry = piece.entry; else for (const from of exits) edge(from, piece.entry, skipping.includes(from) ? { kind: 'skip', label: 'otherwise' } : {});
      exits = piece.exits; skipping = piece.skipFrom ?? [];
      if (!exits.length) break;
    }
    return entry ? { entry, exits, pieces } : null;
  };
  const one = item => {
    if (typeof item === 'number') { const id = callStep(item); return id ? { entry: id, exits: [id] } : null; }
    switch (item[0]) {
      case 'if': {
        // The diamond comes first, so the paths it chooses between are drawn after it.
        const decision = node({ label: 'depends on ' + (item[1].map(shown).join(', ') || 'a condition'), kind: 'decision', desc: 'Either/or: only one of these paths runs.' });
        const arms = item[2].map(arm => seq(arm));
        if (!arms.some(Boolean)) { level.nodes = level.nodes.filter(n => n.id !== decision); return null; }
        const exits = [];
        arms.forEach((arm, i) => {
          if (arm) { edge(decision, arm.entry, { kind: 'either', label: { if: 'if', elif: 'else if', else: 'else', case: 'case' }[item[3]?.[i]] ?? '' }); exits.push(...arm.exits); }
        });
        const skips = arms.some(arm => !arm) || arms.length < 2;
        return { entry: decision, exits: [...new Set([...exits, ...(skips ? [decision] : [])])], skipFrom: skips ? [decision] : [] };
      }
      case 'loop': {
        const before = level.nodes.length, piece = seq(item[3]);
        if (!piece) return null;
        level.groups.push({ id: builder.groupId(), kind: 'loop', label: item[2].length ? (item[1] === 'while' ? '↻ while ' : '↻ for each ') + item[2].map(shown).join(', ') : item[1] === 'while' ? '↻ repeats until it stops' : '↻ for each item', members: level.nodes.slice(before).map(n => n.id) });
        return { ...piece, inner: piece.pieces };
      }
      case 'try': {
        const body = seq(item[1]), handler = item[2].map(arm => seq(arm)).find(Boolean);
        if (!body) return handler ?? null;
        if (handler) edge(body.entry, handler.entry, { kind: 'error', label: 'if it fails' });
        return { entry: body.entry, exits: [...body.exits, ...(handler?.exits ?? [])] };
      }
      case 'par': {
        const fork = node({ label: 'at the same time', kind: 'decision', desc: 'These run together.' });
        const parts = item[1].map(one).filter(Boolean);
        if (!parts.length) { level.nodes = level.nodes.filter(n => n.id !== fork); return null; }
        for (const part of parts) edge(fork, part.entry, { kind: 'together', label: 'together' });
        return { entry: fork, exits: parts.flatMap(part => part.exits) };
      }
      case 'cb': {
        const call = item[1] >= 0 ? callStep(item[1], true) : null, before = level.nodes.length, inner = seq(item[2]);
        if (!inner) return call ? { entry: call, exits: [call] } : null;
        if (!call) return inner;
        level.groups.push({ id: builder.groupId(), kind: 'inside', label: 'inside ' + level.nodes.find(n => n.id === call).label, members: level.nodes.slice(before).map(n => n.id) });
        edge(call, inner.entry, { kind: 'inside', label: 'runs' });
        return { entry: call, exits: inner.exits };
      }
      case 'later': {
        const id = node({ label: `later: ${item[2] ?? item[1]}`, kind: 'sink', uncertain: true, desc: `Scheduled with ${item[1]}; runs later, not now.` });
        return { entry: id, exits: [id] };
      }
      case 'ret': return { entry: node({ label: 'returns', kind: 'sink', desc: 'This path ends here.' }), exits: [] };
      case 'raise': return { entry: node({ label: 'stops with an error', kind: 'sink', desc: 'This path raises an error.' }), exits: [] };
      default: return null;
    }
  };

  const body = seq(shape, true);
  if (body) edge(start, body.entry, { label: 'starts' });
  // Calls in a row into the same library (pygame.init, display.set_mode, …) become one box.
  for (let changed = true; changed;) {
    changed = false;
    for (const a of level.nodes) {
      if (!a.library) continue;
      const out = level.edges.filter(e => e.from === a.id);
      const b = out.length === 1 && out[0].kind === 'then' && level.nodes.find(n => n.id === out[0].to);
      if (!b || b.library !== a.library || level.edges.filter(e => e.to === b.id).length !== 1) continue;
      const sameFrames = level.groups.every(g => g.members.includes(a.id) === g.members.includes(b.id));
      if (!sameFrames) continue;
      a.calls = [...(a.calls ?? [a.label]), b.label];
      a.label = (a.library + ': ' + a.calls.map(name => name.split('.').at(-1)).join(', ')).slice(0, 60);
      a.desc = `Hands work to ${a.library}: ${a.calls.join(', ')}.`;
      level.edges = level.edges.filter(e => e.to !== b.id).map(e => e.from === b.id ? { ...e, from: a.id } : e);
      level.nodes = level.nodes.filter(n => n.id !== b.id);
      for (const g of level.groups) g.members = g.members.filter(m => m !== b.id);
      changed = true;
      break;
    }
  }
  // A final return adds nothing: the flow simply ends.
  const last = level.nodes.at(-1);
  if (last?.label === 'returns' && !level.edges.some(e => e.from === last.id)) {
    const into = level.edges.filter(e => e.to === last.id);
    if (into.length === 1 && into[0].kind === 'then') { level.nodes.pop(); level.edges = level.edges.filter(e => e.to !== last.id); }
  }
  // A frame never names a box that is gone (a loop whose last step is the final return).
  const drawn = new Set(level.nodes.map(n => n.id));
  for (const g of level.groups) g.members = g.members.filter(id => drawn.has(id));
  level.groups = level.groups.filter(g => g.members.length);
  // Long floors fold into phases: frames of consecutive top-level steps, collapsed until opened.
  if (body && level.nodes.length - 1 > maxBoxes) {
    const total = body.pieces.reduce((sum, piece) => sum + piece.ids.length, 0), size = Math.max(3, Math.ceil(total / 6));
    // A big loop is split into phases inside it rather than becoming one huge phase.
    const expand = list => list.flatMap(piece => piece.ids.length > size * 1.5 && piece.inner?.length > 1 ? expand(piece.inner) : [piece.ids]);
    const pieces = expand(body.pieces).filter(ids => ids.length);
    let current = [];
    const close = () => {
      const members = current.filter(id => level.nodes.some(n => n.id === id));
      if (members.length >= 2) {
        const steps = members.map(id => level.nodes.find(n => n.id === id)).filter(n => n.room || n.library);
        const name = steps.length ? (steps.length > 1 ? `${steps[0].label} … ${steps.at(-1).label}` : steps[0].label) : 'Steps';
        level.groups.push({ id: builder.groupId(), kind: 'phase', label: name.slice(0, 60), members, collapsed: true });
      }
      current = [];
    };
    for (const piece of pieces) { current.push(...piece); if (current.length >= size) close(); }
    close();
  }
  return level;
}

const countCalls = items => items.reduce((sum, item) => sum + (typeof item === 'number' ? 1 : Array.isArray(item) ? countCalls(item.filter(Array.isArray).flat()) + item.filter(x => typeof x === 'number').length : 0), 0);
