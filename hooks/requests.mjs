// With each message the developer types, the agent is told what waits on the canvas. Silent and quick everywhere else:
// it only reads .denest in the project, and loads nothing more when there is none.
import { existsSync } from 'node:fs';
import { dirname, join, parse, resolve } from 'node:path';

let text = '';
for await (const chunk of process.stdin) text += chunk;
try {
  let root = resolve(JSON.parse(text || '{}').cwd ?? process.cwd());
  while (!existsSync(join(root, '.denest', 'local.json')) && root !== parse(root).root) root = dirname(root);
  if (existsSync(join(root, '.denest', 'local.json'))) {
    const { readStore } = await import('../src/server/store.mjs'), { pendingRequests } = await import('../src/map/maps.mjs');
    const { docs } = readStore(root), waiting = pendingRequests(docs);
    if (waiting.length) {
      const { requestText } = await import('../src/text.mjs');
      process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext:
        `The developer sent this from the DeNest canvas (project ${root}). Handle it along with their message, as the denest skill says.\n\n${waiting.map(request => requestText(request, docs)).join('\n\n')}` } }));
    }
  }
} catch { /* never in the way of a message */ }
