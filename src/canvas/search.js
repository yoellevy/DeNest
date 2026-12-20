// Search over canvas content: block labels, descriptions, code references, block notes and canvas notes.
// Deterministic and free: words are split (camelCase too), then matched exactly, by prefix, inside a word, or with
// one typo, and weighted by where they match. The browser and the server share this code.
import { getLevel, levelKeys } from './graph.js';

const searchWords = text => (String(text ?? '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().match(/[a-z0-9]+/g) ?? []);
function oneEdit(a, b) {
  if (Math.abs(a.length - b.length) > 1 || a.length < 5) return false;
  // Two neighbouring letters swapped ("enrty") counts as one typo.
  if (a.length === b.length) {
    const diff = [...a].flatMap((c, i) => (c === b[i] ? [] : [i]));
    if (diff.length === 2 && diff[1] === diff[0] + 1 && a[diff[0]] === b[diff[1]] && a[diff[1]] === b[diff[0]]) return true;
  }
  let i = 0, j = 0, edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}
function wordScore(term, words) {
  let best = 0;
  for (const word of words) {
    const score = word === term ? 3 : word.startsWith(term) ? 2 : term.length >= 3 && word.includes(term) ? 1.2 : oneEdit(term, word) ? 1 : 0;
    if (score > best) best = score;
    if (best === 3) break;
  }
  return best;
}

// Everything findable in one pipeline's graph, with where it lives.
export function searchItems(graph, pipeline = {}) {
  const items = [];
  for (const key of levelKeys(graph)) {
    const level = getLevel(graph, key);
    for (const node of level?.nodes ?? []) {
      items.push({ kind: 'block', pipelineId: pipeline.id, pipelineTitle: pipeline.title, level: key, id: node.id, label: node.label,
        fields: [[node.label, 3], [node.ref, 2], [node.desc, 1], [(node.blockNotes ?? []).map(note => note.text).join(' '), 1]] });
    }
    // Logic blocks (not its inputs and dotted ends), found like any block and opened in Logic.
    for (const node of level?.layers?.logic?.nodes ?? []) {
      if (['input', 'portal'].includes(node.kind)) continue;
      items.push({ kind: 'block', layer: 'logic', pipelineId: pipeline.id, pipelineTitle: pipeline.title, level: key, id: node.id, label: node.label,
        fields: [[node.label, 3], [node.ref, 2], [node.desc, 1], [(node.blockNotes ?? []).map(note => note.text).join(' '), 1]] });
    }
  }
  for (const note of graph.notes ?? []) {
    items.push({ kind: 'note', pipelineId: pipeline.id, pipelineTitle: pipeline.title, level: note.level ?? 'root', id: note.id,
      label: String(note.text ?? '').slice(0, 60), fields: [[note.text, 1.5]] });
  }
  return items;
}

export function searchCanvas(items, query, limit = 20) {
  const terms = [...new Set(searchWords(query))].slice(0, 8), phrase = String(query ?? '').trim().toLowerCase();
  if (!terms.length) return [];
  const results = [];
  for (const item of items) {
    const fieldWords = item.fields.map(([text, weight]) => [searchWords(text), weight, String(text ?? '').toLowerCase()]);
    let score = 0, matched = 0;
    for (const term of terms) {
      let best = 0;
      for (const [words, weight] of fieldWords) best = Math.max(best, wordScore(term, words) * weight);
      if (best) matched++;
      score += best;
    }
    // Every word should match somewhere; a partial match still counts, ranked well below a full one.
    if (!matched) continue;
    if (matched < terms.length) score *= 0.35 * matched / terms.length;
    if (phrase.length > 2 && fieldWords[0][2].includes(phrase)) score += 4;
    const where = fieldWords.find(([words]) => terms.some(term => wordScore(term, words) > 0));
    const snippet = where && where !== fieldWords[0] ? String(item.fields[fieldWords.indexOf(where)][0]).slice(0, 120) : '';
    results.push({ kind: item.kind, ...(item.layer ? { layer: item.layer } : {}), pipelineId: item.pipelineId, pipelineTitle: item.pipelineTitle, level: item.level, id: item.id, label: item.label,
      ...(snippet ? { snippet } : {}), score: Math.round(score * 10) / 10 });
  }
  return results.sort((a, b) => b.score - a.score || String(a.label).localeCompare(String(b.label))).slice(0, limit);
}
