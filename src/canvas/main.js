import { emptyGraph } from './graph.js';
import { createModel } from './model.js';
import { createProjectSync } from './project.js';
import { mountApp } from './view.js';

let app = null;
const model = createModel(emptyGraph('draft'));
const sync = createProjectSync({ claude: window.claude, model, onChange: () => app?.refresh() });
app = mountApp(document.getElementById('app'), model, sync);
window.__vpc = { model, sync };
sync.start();
