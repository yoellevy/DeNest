#!/usr/bin/env node
// denest: the commands. Everything runs on this computer; the only network address used is the local server's.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const help = `denest: a local map of one flow of your code

  denest map "<what>"          draw a map of a flow (name a function, file or route); without words, an overview
                               (--open shows it at once; the page says it is being checked until: denest check --ok)
  denest draft                 a map of instructions (skill, prompt, plugin file) as you read them; JSON like refine:
                               {"title", "blocks": [{"id", "name", "desc", "at": "path:line", "quote", "when", "runs", "kind"}],
                               "arrows": [{"from", "to", "label"}], "frames": [{"kind", "name", "at", "quote", "blocks"}]}
                               (--map or --request to read an existing one again)
  denest compare <branch> ["<what>"]   one flow here against another branch: added, deleted, modified
                               (--map compares a map you have; --head <branch> instead of the current files;
                               without a flow, the one that reaches the most changes)
  denest close [map]           close a comparison
  denest open [map]            open the canvas in the browser
  denest read [map]            the map as text, with path:line   (--level root or sub:<block> for one level)
  denest requests              what the developer sent from the canvas
  denest done <request>        mark it done and draw the map again from the new code   (--note "<one sentence>")
                               (--unchanged when no change to the code is needed)
  denest export [map]          one HTML file of a map, to share   (--out <file>)
  denest redraw [map]          draw a map again from the code as it is now
  denest refine                make a map easier to read: JSON on standard input or in --file, with
                               {"title", "blocks": {"n3": {"name", "brief", "desc", "when"}}, "data": {"code_name": "words"}, "sections": [{"name", "brief", "desc", "blocks": ["n3", "n4"]}],
                               "side": ["n7"]}
  denest check [map]           what on a map looks wrong, missing or unexplained, and the code to compare it with
                               (--level sub:<block> for the inside of a block; --ok when it agrees with the code, --note "<what you checked>")
  denest fix                   add, connect or remove what DeNest got wrong; JSON on standard input or in --file, each with the code that shows it
                               {"add": [{"id", "name", "brief", "desc", "kind", "when", "level", "frame", "at": "path:line", "quote"}],
                               "connect": [{"from", "to", "data", "at", "quote"}], "remove": [{"block" | "from", "to", "data", "why", "at", "quote"}]}
  denest name <block>="<name>" give functions plain names, on every map
  denest correct               say what a call really runs; checked against the code, then the map is drawn again
      --block <id> | --in <Class.method> --call <self.heads>    the call
      --runs <Class.method | function | path:line>              what it runs (repeat for several; key=Class for dictionaries)
      --evidence <path:line>   where the code shows it          --by <cfg.type>  the name that decides
      --said "<words>"         the developer's own words        --request <id>   the canvas question it answers
      --file <json>            several at once, drawn again once: [{"block" | "in", "call", "runs": [], "evidence": [], "by", "said"}]
      --list | --forget <id>   corrections given so far
  denest setup                 gets the three packages DeNest needs from npm, if installing did not
  denest stop                  stop the local server (it also ends by itself when no page is open)

  --map <map> chooses the map (default: the newest), --root <folder> the project (default: here).`;

const options = { root: { type: 'string' }, map: { type: 'string' }, level: { type: 'string' }, out: { type: 'string' }, head: { type: 'string' }, file: { type: 'string' }, note: { type: 'string' }, block: { type: 'string' }, in: { type: 'string' }, call: { type: 'string' },
  runs: { type: 'string', multiple: true }, evidence: { type: 'string', multiple: true }, by: { type: 'string' }, said: { type: 'string' }, request: { type: 'string' },
  unchanged: { type: 'boolean' }, ok: { type: 'boolean' }, open: { type: 'boolean' }, list: { type: 'boolean' }, forget: { type: 'string' }, help: { type: 'boolean', short: 'h' } };

function show(link) {
  // For computers without a screen, and tests.
  if (process.env.DENEST_NO_OPEN) return;
  const [program, ...args] = { win32: ['rundll32', 'url.dll,FileProtocolHandler', link], darwin: ['open', link] }[process.platform] ?? ['xdg-open', link];
  spawn(program, args, { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
}
const lostFixes = result => result.fixesGone?.length ? [`Your earlier fixes whose code is gone were left out: ${result.fixesGone.join(', ')}`] : [];
const home = fileURLToPath(new URL('..', import.meta.url));
function setup() {
  const result = spawnSync('npm ci --omit=dev --ignore-scripts --no-audit --no-fund', { cwd: home, stdio: 'inherit', shell: true });
  if (result.status !== 0) throw Error('npm could not get the packages. Check that npm works and this computer is online, then try again');
  console.log('DeNest is ready.');
}

async function main() {
  const { values, positionals: [command, ...rest] } = parseArgs({ options, allowPositionals: true });
  if (!command || values.help || command === 'help') return console.log(help);
  // Installed as a plugin, the packages it needs are not there yet. Nothing is downloaded without being asked.
  if (command === 'setup') return setup();
  if (!existsSync(join(home, 'node_modules', 'elkjs'))) throw Error('One-time setup is needed. Run: denest setup (it downloads three packages from npm)');
  const { connect, findRoot, stopServer } = await import('../src/server/client.mjs');
  const root = values.root ? resolve(values.root) : findRoot(process.cwd()) ?? process.cwd();

  if (command === 'serve') {
    const { startServer } = await import('../src/server/server.mjs');
    const { server } = await startServer({ root, idleMinutes: 30 });
    for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { server.close(); server.closeAllConnections(); });
    return;
  }
  if (command === 'stop') return console.log(await stopServer(root) ? 'Stopped.' : 'DeNest was not running for this project.');
  if (!['map', 'compare', 'close', 'draft', 'open', 'read', 'requests', 'export', 'done', 'redraw', 'refine', 'check', 'fix', 'name', 'correct'].includes(command)) throw Error(`There is no command "${command}". See: denest help`);

  const { mapText, requestText } = await import('../src/text.mjs');
  const { currentGraph, pendingRequests, pickMap } = await import('../src/map/maps.mjs');
  const { readStore } = await import('../src/server/store.mjs');
  // Looking needs no server.
  if (command === 'read') {
    const { docs } = readStore(root), id = pickMap(docs, rest[0] ?? values.map), graph = currentGraph(docs, id);
    return console.log(`Map "${docs['pipelines/' + id].title}" (${id}), version ${graph.id}. ${graph.engine?.mode === 'draft' ? `Read from ${graph.engine.sources.join(', ')} by an agent; each block quotes the file.` : 'Drawn from the code. Where it is wrong: denest fix.'}\n${mapText(graph, values.level) || `There is no level ${values.level}`}`);
  }
  if (command === 'export') {
    const { docs } = readStore(root), { exportPage } = await import('../src/server/page.mjs'), id = pickMap(docs, rest.join(' ') || values.map), title = docs['pipelines/' + id].title;
    const file = resolve(values.out ?? `${title.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').toLowerCase() || 'map'}.html`);
    writeFileSync(file, exportPage(title, currentGraph(docs, id)));
    return console.log(`Saved ${file}. It opens without DeNest. It holds names, paths, descriptions and your notes from this map, no code.`);
  }
  if (command === 'requests') {
    const { docs } = readStore(root), open = pendingRequests(docs);
    return console.log(open.map(request => requestText(request, docs)).join('\n\n') || 'Nothing is waiting.');
  }

  const work = await import('../src/map/project.mjs');
  // What to look at on a level, with the lines of code it stands for.
  const checked = async (graph, level = 'root') => {
    if (graph?.engine?.mode !== 'flow') return '';
    const { checkText } = await import('../src/map/check.mjs'), { readProject } = await import('../src/map/index.mjs'), { getLevel } = await import('../src/canvas/graph.js');
    const layer = getLevel(graph, level)?.layers?.logic, unit = layer && (await readProject(root)).graph.units.get(layer.unit ?? graph.engine.entry);
    return checkText(graph, level, unit ? `${unit.path}:${unit.start}${unit.end ? '-' + unit.end : ''}` : null);
  };
  if (command === 'correct' && values.list) return console.log((await work.listCorrections(root)).map(item => `${item.id} ${item.text} (${item.from === 'developer' ? 'from the developer' : 'from the agent'}, ${item.checked ? 'checked' : 'not confirmed'}${item.stale ? '; its code is gone, so it is not used' : ''})`).join('\n') || 'No corrections yet.');
  if (command === 'done' && !rest[0]) throw Error('Say which request: denest done <request>');
  const store = await connect(root), project = { root, store };

  if (command === 'map') {
    const drawn = await work.createMap(project, rest.join(' '), { check: true });
    if (values.open) show(store.link(drawn.id));
    return console.log([`Map "${drawn.title}" (${drawn.id}): ${store.link(drawn.id)}`, drawn.summary, ...(drawn.notSeen ? [(drawn.notSeen.startsWith('Calls only') ? '' : 'Not seen: ') + drawn.notSeen] : []),
      ...(drawn.alternatives.length ? ['Other starts that fit: ' + drawn.alternatives.join('; ')] : []), '', mapText(drawn.graph, 'root'), '', await checked(drawn.graph)].join('\n'));
  }
  const { docs } = await store.read();
  const json = () => { try { return JSON.parse(readFileSync(values.file ?? 0, 'utf8')); } catch (error) { throw Error('Give JSON on standard input or with --file: ' + error.message); } };
  if (command === 'compare') {
    if (!rest[0]) throw Error('Say which branch to compare with: denest compare main');
    const drawn = await work.createComparison(project, rest[0], { head: values.head, intent: rest.slice(1).join(' '), from: values.map ? pickMap(docs, values.map) : null });
    if (drawn.same) return console.log(`No function differs between ${drawn.branch.name} and ${drawn.other.name} in the code DeNest reads.`);
    const c = drawn.compare;
    return console.log([`Comparison "${drawn.title}" (${drawn.id}): ${store.link(drawn.id)}`, `${c.head} against ${c.base} (${c.baseCommit}). Added: only in ${c.head}. Deleted: only in ${c.base}.`,
      `In this flow: ${c.added} added, ${c.deleted} deleted, ${c.modified} modified, ${c.inside} changed further inside.${c.self ? ` ${c.self} itself: ${c.selfLines}.` : ''}`,
      ...(drawn.elsewhere.length ? [`Changed outside this flow (${drawn.elsewhere.length}): ${drawn.elsewhere.slice(0, 20).join('; ')}${drawn.elsewhere.length > 20 ? '; …' : ''}`] : []), '', mapText(drawn.graph, 'root')].join('\n'));
  }
  if (command === 'close') {
    const id = pickMap(docs, rest.join(' ') || values.map);
    if (currentGraph(docs, id)?.engine?.mode !== 'compare') throw Error(`"${docs['pipelines/' + id].title}" is not a comparison. The developer deletes other maps on the canvas`);
    await work.closeMap(project, id);
    return console.log('Closed.');
  }
  if (command === 'draft') {
    const open = values.request && pendingRequests(docs).find(item => item.id === values.request);
    if (values.request && !open) throw Error(`There is no open request ${values.request}`);
    const drawn = await work.createDraft(project, json(), { map: open?.map ?? (values.map ? pickMap(docs, values.map) : null), request: values.request, note: values.note });
    return console.log([`Map "${drawn.title}" (${drawn.id}): ${store.link(drawn.id)}`, 'Every block and frame quotes the file. The order and arrows are your reading: tell the developer so.', '', mapText(drawn.graph, 'root')].join('\n'));
  }
  if (command === 'done') {
    const result = await work.finishRequest(project, rest[0], values.note, { unchanged: values.unchanged, check: true });
    return console.log([`Done.${result.redrawn ? ` The map was drawn again from the code${result.changed ? '' : ', and its steps are the same as before'}: ${store.link(result.map)}` : ''}`,
      ...(result.stillThere?.length ? [`Still in the code, though it was marked to remove: ${result.stillThere.join(', ')}`] : []), ...(result.moved ? [result.moved] : []),
      ...(result.redrawn ? [...lostFixes(result), '', mapText(result.graph, 'root'), '', await checked(result.graph)] : [])].join('\n'));
  }
  const asked = values.request && pendingRequests(docs).find(item => item.id === values.request);
  if (values.request && !asked) throw Error(`There is no open request ${values.request}`);
  const id = asked?.map ?? pickMap(docs, ['open', 'redraw'].includes(command) ? rest.join(' ') || values.map : values.map);

  if (command === 'redraw') {
    const result = await work.refresh(project, id, { check: true });
    if (!result.redrawn) throw Error('This map is an overview, not one flow. Make a new one: denest map');
    if (result.draft) return console.log(`${result.gone.length ? `No longer in the file: ${result.gone.join(', ')}. Read it again and draft the flow: denest draft --map ${id}` : 'Every block is still in the file. New steps only show after denest draft --map ' + id}\n${store.link(id)}`);
    return console.log([`Drawn again from the code${result.changed ? '' : '; its steps are the same as before'}: ${store.link(id)}`, ...(result.moved ? [result.moved] : []), ...lostFixes(result), '', mapText(result.graph, 'root'), '', await checked(result.graph)].join('\n'));
  }

  if (command === 'open') {
    show(store.link(id));
    return console.log(store.link(id));
  }
  if (command === 'check') {
    const level = values.level ?? 'root', graph = currentGraph(docs, id);
    if (values.ok) {
      const { checkLevel } = await import('../src/map/check.mjs');
      if (graph.layers?.logic && checkLevel(graph.layers.logic).flow.length && !values.note) throw Error('The flow still has gaps (see denest check). Fix them, or say with --note why the code really is like that');
      const { left } = await work.reviewMap(project, id, values.note);
      return console.log(`Marked as compared with the code: ${store.link(id)}${left ? `\nThe page still says you are at work: ${left} step${left > 1 ? 's are' : ' is'} not explained yet (denest refine)` : ''}`);
    }
    return console.log(await checked(graph, level) || 'Only a map of one flow drawn from code can be checked.');
  }
  if (command === 'fix') {
    const { graph } = await work.fixMap(project, id, json());
    return console.log([`Fixed, and each fix shows the code it came from: ${store.link(id)}`, '', mapText(graph, values.level ?? 'root'), '', await checked(graph, values.level ?? 'root')].join('\n'));
  }
  if (command === 'refine') {
    const result = await work.refineMap(project, id, json());
    return console.log(`The map reads better now: ${store.link(id)}${result.kept.length ? `\nLeft as the developer named them: ${result.kept.join(', ')}` : ''}\n\n${await checked(result.graph)}`);
  }
  if (command === 'name') {
    const names = rest.map(item => { const [, block, label] = /^(\w+)=(.+)$/s.exec(item) ?? []; if (!block) throw Error('Write names as <block>="<name>", for example n3="Encode the prompt"'); return { block, label: label.trim() }; });
    if (!names.length) throw Error('Write names as <block>="<name>", for example n3="Encode the prompt"');
    await work.nameBlocks(project, id, names);
    return console.log(`Named ${names.length} block${names.length > 1 ? 's' : ''}: ${store.link(id)}`);
  }
  if (values.forget) { await work.forgetCorrection(project, id, values.forget); return console.log(`Forgotten. The map was drawn again: ${store.link(id)}`); }
  const ran = text => { const [, key, code] = /^([\w.-]{1,40})=(.+)$/.exec(text) ?? [null, null, text]; return { code, ...(key ? { key } : {}) }; };
  if (command === 'correct' && values.file) {
    const list = JSON.parse(readFileSync(values.file === '-' ? 0 : values.file, 'utf8')), items = list.map(({ in: inside, runs, evidence, ...item }) => ({ ...item, inside, runs: [runs ?? []].flat().map(ran), evidence: [evidence ?? []].flat() }));
    if (!items.length || items.some(item => !item.runs.length || !(item.block || (item.inside && item.call)))) throw Error('Each correction names the call ("block", or "in" and "call") and what it "runs"');
    const result = await work.correctAll(project, { map: id, items, request: values.request });
    return console.log([...result.told.map(item => `DeNest understood: ${item.understood}. ${item.checked ? `Checked at ${item.places.join(', ')}.` : `Not confirmed: ${item.unconfirmed.join(', ')} not named at the lines given.`}`), `The map was drawn again once: ${store.link(id)}`, '', mapText(result.graph, 'root'), '', await checked(result.graph)].join('\n'));
  }
  if (!values.runs?.length || !(values.block || (values.in && values.call))) throw Error('Name the call (--block, or --in and --call) and what it runs (--runs). See: denest help');
  const runs = values.runs.map(ran);
  const result = await work.correct(project, { map: id, block: values.block, inside: values.in, call: values.call, runs, by: values.by, evidence: values.evidence, said: values.said, request: values.request });
  console.log([`DeNest understood: ${result.understood}.`,
    result.checked ? `Checked in the code at ${result.places.join(', ')}.` : `Not confirmed: ${result.unconfirmed.join(', ')} not named at ${result.places.join(', ') || 'any line you gave'}. The map marks it as not certain.`,
    result.changed ? `The map was drawn again: ${store.link(id)}` : 'It is kept, but nothing on this map changed. Check that the call is on this map and its name is right.',
    'Tell the developer in one sentence what DeNest understood, and ask whether it is right.'].join('\n'));
}

main().catch(error => { console.error('DeNest: ' + error.message); process.exitCode = 1; });
