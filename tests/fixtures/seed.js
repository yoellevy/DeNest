// Demo store contents shared by unit tests and the Playwright harness.
export const SEED = {
  'meta/main': { title: 'Demo pipeline', target: 'demo', status: 'waiting_user', currentVersion: 'v1', summary: '', progress: {} },
  'graphs/v1': {
    id: 'v1', parent: null, author: 'claude',
    nodes: [
      { id: 'n1', label: 'Load', kind: 'source', desc: 'Read CSV files', ref: 'src/load.py:1', x: 60, y: 80 },
      { id: 'n2', label: 'Clean', kind: 'step', desc: 'Drop bad rows', ref: 'src/clean.py:1', x: 300, y: 80 },
      { id: 'n3', label: 'Train', kind: 'model', desc: 'Fit the model', ref: 'src/train.py:1', x: 540, y: 80 },
    ],
    edges: [
      { id: 'e1', from: 'n1', to: 'n2', label: 'rows' },
      { id: 'e2', from: 'n2', to: 'n3', label: '' },
    ],
    groups: [],
    subgraphs: {},
    notes: [
      { id: 'p1', text: 'cache this step', x: 300, y: 240, level: 'root', status: 'open',
        pointers: [{ kind: 'node', target: 'n2', level: 'root' }] },
    ],
  },
};
