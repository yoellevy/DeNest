// One class, function or method of the project, by name (Class, Class.method) or path:line.
import { fail } from './maps.mjs';

export function exactUnit(graph, query) {
  const text = query.trim(), units = [...graph.units.values()], at = /^(.+):(\d+)$/.exec(text.replaceAll('\\', '/'));
  if (at) {
    const line = Number(at[2]), unit = units.filter(item => item.path === at[1] && item.start <= line && item.end >= line).sort((a, b) => (a.end - a.start) - (b.end - b.start))[0];
    return unit ?? fail(`Nothing is defined at ${text}`);
  }
  const same = units.filter(unit => unit.qname === text), found = same.length ? same : units.filter(unit => unit.qname.endsWith('.' + text) && unit.kind !== 'module');
  if (found.length === 1) return found[0];
  fail(found.length ? `Several are named ${text}; say which by path:line: ${found.slice(0, 8).map(unit => `${unit.path}:${unit.start}`).join(', ')}` : `This project has no class or function named ${text}`);
}
