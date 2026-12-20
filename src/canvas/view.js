import { ROOT, getLevel, levelPath, levelKeys, diffGraphs, danglingPointers, findItem, buildBrief } from './graph.js';
import { NODE_W, NODE_H, NOTE_W, nodeWidth, nodeHeight, noteWidth, wrapText, noteHeight, hasGraphChanges, normalizeGraph } from './model.js';
import { mountCanvasWorkspace } from './workspace.js';
import { mountTouchGestures } from './touch.js';
import { searchItems, searchCanvas } from './search.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const clip = (s, n) => (String(s).length > n ? `${String(s).slice(0, n - 1)}…` : String(s));
const round = (v) => Math.round(v);
const ICON_PATHS = {
  block:'M7 4.5h10A3 3 0 0 1 20 7.5v9a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3v-9a3 3 0 0 1 3-3Z',
  note:'M7 3.5h10a3 3 0 0 1 3 3v8.3a2 2 0 0 1-.6 1.4l-3.7 3.7a2 2 0 0 1-1.4.6H7a3 3 0 0 1-3-3v-11a3 3 0 0 1 3-3Z M14 20v-3a3 3 0 0 1 3-3h3',
  group:'M8 4H6a2 2 0 0 0-2 2v2 M4 11v2 M4 16v2a2 2 0 0 0 2 2h2 M11 20h2 M16 20h2a2 2 0 0 0 2-2v-2 M20 13v-2 M20 8V6a2 2 0 0 0-2-2h-2 M13 4h-2',
  ungroup:'M3 8V3h5 M16 3h5v5 M21 16v5h-5 M8 21H3v-5 M8 12h8',
  plus:'M12 5v14 M5 12h14', minus:'M5 12h14',
  fit:'M8 4H6a2 2 0 0 0-2 2v2 M16 4h2a2 2 0 0 1 2 2v2 M20 16v2a2 2 0 0 1-2 2h-2 M8 20H6a2 2 0 0 1-2-2v-2',
  tidy:'M3 4h6v5H3z M15 15h6v5h-6z M6 9v9h9',
  download:'M12 3v11 M8 10l4 4 4-4 M4 16v2a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3v-2',
  undo:'M9 4L4 9l5 5 M4 9h10a6 6 0 0 1 0 12',
  redo:'M15 4l5 5-5 5 M20 9H10a6 6 0 0 0 0 12',
  send:'M4.8 3.7 20 10.7q1.6.8 0 1.6L4.8 20.3q-1.4.7-1-1L6 12 3.8 4.7q-.4-1.7 1-1Z M6 12h10',
  chat:'M3 4h18v13H9l-6 4z',
  plan:'M8 4.5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-12a2 2 0 0 0-2-2h-1 M9 3h6v4H9z M9 11h6 M9 15h4',
  settings:'M4 6h16 M4 12h16 M4 18h16 M8 3v6 M16 9v6 M10 15v6',
  down:'M6 9l6 6 6-6', up:'M6 15l6-6 6 6', right:'M9 6l6 6-6 6',
  history:'M4 10a8 8 0 1 1 1 7 M4 4v6h6 M12 7v5l3 2',
  left:'M15 6l-6 6 6 6',
  more:'M5 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2 M12 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2 M19 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2',
  duplicate:'M9 8h9a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3h-7a3 3 0 0 1-3-3V9 M15 4H6a3 3 0 0 0-3 3v8',
  trash:'M3 6h18 M9 6V3h6v3 M6 6l1 15h10l1-15 M10 10v7 M14 10v7',
  jump:'M14 4h6v6 M20 4l-9 9 M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4',
  search:'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14 M20 20l-4-4',
};
const icon = name => `<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICON_PATHS[name] || ICON_PATHS.note}"/></svg>`;
// Named NODE_KINDS: all modules share one scope after bundling, and graph.js already has KINDS.
const NODE_KINDS = ['step', 'source', 'model', 'decision', 'store', 'sink'];
const STATUS_TEXT = {
  waiting_user: 'Your turn — edit the canvas, then Send',
  claude_working: 'Claude is working…',
  approved: 'Approved — confirm in your Claude chat',
  executing: 'Claude is executing the plan…',
  done: 'Done',
};

// SVG rules live here (not in canvas.css) so PNG export can embed them with resolved colors.
const SVG_CSS = `
.node .body { fill: var(--node); stroke: var(--blueprint); stroke-width: 1.5; }
.node .label { fill: var(--node-ink); font: 600 13px system-ui, sans-serif; }
.node.selected .body { stroke: var(--accent); stroke-width: 2.5; }
.node .note-count rect { fill: var(--accent); }
.node .note-count text { fill: #fff; font: 600 11px system-ui, sans-serif; }
.node .handle, .note .pointer-handle { fill: var(--accent); opacity: 0; cursor: crosshair; }
.node:hover .handle, .node.selected .handle, .note:hover .pointer-handle, .note.selected .pointer-handle { opacity: 1; }
.badge { fill: var(--muted); font: 12px system-ui, sans-serif; }
.edge .line { fill: none; stroke: var(--blueprint); stroke-width: 1.8; }
.edge .hit { fill: none; stroke: transparent; stroke-width: 14; }
.edge.selected .line { stroke: var(--accent); stroke-width: 2.5; }
.edge text { fill: var(--muted); font: 12px system-ui, sans-serif; }
.edge-end { fill: var(--panel); stroke: var(--accent); stroke-width: 2; cursor: grab; }
.group rect { fill: var(--group); stroke: var(--accent); stroke-dasharray: 4 4; }
.group text { fill: var(--accent); font: 600 12px system-ui, sans-serif; }
.group.selected rect { stroke-width: 2.5; }
.note rect { fill: var(--note); stroke: var(--changed); }
.note text { fill: var(--note-ink); font: 13px system-ui, sans-serif; }
.note.selected rect { stroke: var(--accent); stroke-width: 2; }
.note.resolved { opacity: 0.5; }
.pointer .vis { stroke: var(--changed); stroke-width: 2; pointer-events: none; }
.pointer .hit { stroke: transparent; stroke-width: 12; pointer-events: stroke; }
.pointer.dangling .vis { stroke: var(--removed); stroke-dasharray: 3 4; }
.diff-added .body, .diff-added .line, .diff-added rect { stroke: var(--added); stroke-width: 3; }
.diff-changed .body, .diff-changed .line, .diff-changed rect { stroke: var(--changed); stroke-width: 3; }
.diff-removed rect { fill: none; stroke: var(--removed); stroke-dasharray: 6 4; }
.diff-removed text { fill: var(--removed); font: 13px system-ui, sans-serif; }
.diff-removed path { fill: none; stroke: var(--removed); stroke-width: 2; stroke-dasharray: 6 4; }
.proposal-controls { position: absolute; z-index: 7; top: 44px; left: 12px; max-width: calc(100% - 24px); padding: .4rem .75rem; display: flex; flex-wrap: wrap; align-items: center; gap: .5rem; background: var(--panel); border: 1px solid var(--line); border-radius: 8px; }
.proposal-controls[hidden] { display: none; }
.status-in_progress .body { stroke: var(--changed); stroke-width: 3; }
.status-done .body { stroke: var(--added); stroke-width: 3; }
.node.linked .body { fill: var(--group); stroke-dasharray: 6 4; }
.node .link-badge { fill: none; stroke: var(--accent); stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
.edge.cross .line { stroke-dasharray: 7 5; }
.node .agent-mark rect { fill: var(--changed); }
.flow-node.kind-decision .body { fill: var(--group); }
.flow-node.kind-phase .body { fill: var(--panel); stroke-width: 2; }
.flow-node.kind-phase .phase-back { fill: var(--group); opacity: .8; }
.flow-node.kind-phase .badge { font-size: 11px; }
.flow-node.library .body { fill: var(--bg); stroke-dasharray: 2 3; }
.flow-node.uncertain .body { stroke-dasharray: 6 4; }
.flow-node.kind-sink .body { fill: var(--bg); }
.flow-frame.frame-loop rect { stroke-dasharray: 3 3; fill: none; }
.flow-frame.frame-inside rect { stroke-dasharray: 1 4; fill: none; }
.flow-frame.frame-phase rect { fill: var(--group); }
.flow-frame.removed rect { opacity: .35; stroke-dasharray: 2 6; } .flow-frame.selected rect { stroke-width: 2.5; }
.flow-frame .phase-close { fill: var(--accent); cursor: pointer; font-size: 11px; pointer-events: all; }
.flow-edge.kind-skip .line, .flow-edge.kind-together .line { stroke-dasharray: 5 4; }
.flow-edge.kind-error .line { stroke: var(--removed); stroke-dasharray: 5 4; }
.flow-edge.kind-either text, .flow-edge.kind-skip text { fill: var(--accent); }
.logic-frame > rect { fill: var(--group); stroke: color-mix(in srgb, var(--accent) 45%, transparent); stroke-width: 1.5; stroke-dasharray: 6 4; }
.logic-frame.frame-together > rect { fill: none; stroke: var(--line); }
.logic-frame.frame-branch > rect, .logic-frame.frame-try > rect { fill: none; stroke: color-mix(in srgb, #b98927 55%, transparent); }
.logic-frame.frame-path > rect { fill: color-mix(in srgb, #b98927 5%, transparent); stroke: color-mix(in srgb, #b98927 35%, transparent); stroke-dasharray: 2 4; }
.logic-frame.frame-plain > rect, .logic-frame.frame-user > rect { fill: none; stroke: var(--line); stroke-dasharray: none; }
.logic-frame .badge .fold { fill: var(--muted); cursor: pointer; }
.logic-frame.removed > rect { fill: none; opacity: .35; stroke-dasharray: 2 6; } .logic-frame.removed .badge { opacity: .5; } .logic-frame.removed .badge .fold { display: none; }
.review-thread { border: 1px solid var(--line); border-radius: 10px; padding: 8px 10px; margin: 8px 0; }
.review-thread .status { font-size: 11px; padding: 1px 8px; border-radius: 9px; border: 1px solid var(--line); margin-right: 6px; }
.review-thread .status.s-done { color: #2d8a67; border-color: #2d8a67; } .review-thread .status.s-not_done, .review-thread .status.s-not_possible { color: #bd4f62; border-color: #bd4f62; }
.review-thread .status.s-question, .review-thread .status.s-bigger_change { color: #b98927; border-color: #b98927; } .review-thread .status.s-will_do, .review-thread .status.s-agreed { color: var(--accent); border-color: var(--accent); }
.review-thread .msg { font-size: 12px; margin: 4px 0; } .review-thread .msg b { font-weight: 600; }
.review-thread textarea { width: 100%; box-sizing: border-box; } .review-thread .row { display: flex; gap: 6px; margin-top: 4px; flex-wrap: wrap; }
.review-setting { display: block; margin: 10px 0; font-size: 12px; } .review-title { margin-top: 14px; }
.logic-node .thread-mark rect, .logic-frame .thread-mark rect { fill: var(--panel); stroke: var(--accent); } .logic-node .thread-mark text, .logic-frame .thread-mark text { font: 11px system-ui, sans-serif; fill: var(--accent); }
.logic-node.kind-folded .body { stroke: color-mix(in srgb, var(--accent) 55%, var(--line)); stroke-width: 1.5; stroke-dasharray: 6 3; }
.logic-node.kind-folded .stack { fill: var(--panel); stroke: var(--line); }
.logic-frame .badge rect, .logic-node .chip rect, .logic-node .when rect, .logic-node .tag rect, .logic-edge .pill rect { fill: var(--panel); stroke: var(--line); }
.logic-frame .badge text { fill: var(--accent); font: 12px system-ui, sans-serif; }
.logic-edge .line { fill: none; stroke: var(--blueprint); stroke-width: 1.6; }
.logic-edge.kind-state .line { stroke: var(--muted); stroke-dasharray: 6 5; }
.logic-edge.kind-cross .line { stroke: var(--accent); stroke-width: 2; stroke-dasharray: 1.5 5; stroke-linecap: round; }
.logic-edge.kind-loop .line { stroke: var(--accent); stroke-dasharray: 7 5; }
.logic-edge.kind-fail .line { stroke: var(--removed); stroke-dasharray: 5 4; }
.logic-edge.hot .line { stroke: var(--accent); stroke-width: 2.6; }
.logic-edge { cursor: pointer; }
.logic-edge.selected .line { stroke-width: 3.2; filter: drop-shadow(0 0 3px color-mix(in srgb, var(--accent) 60%, transparent)); }
.logic-node { cursor: grab; }
.logic-node.by-user .body { stroke: var(--changed); stroke-width: 1.6; stroke-dasharray: 6 3; }
.logic-node.by-user .tag text, .logic-node.removed .tag text { fill: var(--changed); }
.logic-node.removed { opacity: .5; }
.logic-node.removed .title { text-decoration: line-through; }
.logic-node.removed .tag text { fill: var(--removed); }
.logic-node.status-in_progress .body { stroke: var(--changed); stroke-width: 3; }
.logic-node.status-done .body { stroke: var(--added); stroke-width: 3; }
.logic-node.diff-added .body { stroke: var(--added); stroke-width: 3; }
.logic-node .note-count rect { fill: var(--note); stroke: var(--changed); }
.logic-node .note-count text { fill: var(--note-ink); font: 10.5px system-ui, sans-serif; }
.logic-edge.by-user .line { stroke: var(--changed); stroke-dasharray: 6 3; }
.logic-edge.removed { opacity: .4; }
.logic-edge.removed .line { stroke: var(--removed); }
.logic-frame.by-user > rect { stroke: var(--changed); }
.logic-frame.selected > rect { stroke-width: 2.5; }
.logic-gone rect { fill: var(--panel); stroke: var(--removed); stroke-dasharray: 5 4; }
.logic-gone text { fill: var(--removed); }
.logic-edge.dim { opacity: .22; }
.logic-edge .pill text { fill: var(--muted); font: 11px system-ui, sans-serif; }
.logic-edge.hot .pill rect { stroke: var(--accent); } .logic-edge.hot .pill text { fill: var(--accent); }
.logic-node .body { fill: var(--node); stroke: var(--line); stroke-width: 1.2; }
.logic-node:hover .body { stroke: color-mix(in srgb, var(--accent) 50%, var(--line)); }
.logic-node.selected .body { stroke: var(--accent); stroke-width: 2.5; }
.logic-node .stack { fill: var(--node); stroke: var(--line); }
.logic-node .title { fill: var(--node-ink); font: 600 13px system-ui, sans-serif; }
.logic-node .sub { fill: var(--muted); font: 11.5px system-ui, sans-serif; }
.logic-node .chip text { fill: var(--accent); font: 10.5px system-ui, sans-serif; }
.logic-node .tag text { fill: var(--muted); font: 10px system-ui, sans-serif; }
.logic-node .when text { fill: var(--changed); font: 10px system-ui, sans-serif; }
.logic-node .port { fill: var(--panel); stroke: var(--blueprint); stroke-width: 1.5; }
.logic-node.kind-input .body { fill: none; stroke-dasharray: 5 4; }
.logic-node.kind-portal .body { fill: color-mix(in srgb, var(--accent) 7%, var(--panel)); stroke: color-mix(in srgb, var(--accent) 60%, var(--line)); stroke-dasharray: 5 4; stroke-width: 1.5; }
.logic-node.kind-portal .title { fill: var(--accent); }
.logic-node.kind-result .body { fill: color-mix(in srgb, var(--added) 14%, var(--panel)); }
.logic-node.kind-error .body { fill: color-mix(in srgb, var(--removed) 14%, var(--panel)); }
.logic-node.kind-store .body { stroke-dasharray: 5 3; stroke-width: 1.5; }
.logic-node.kind-region .body { stroke: color-mix(in srgb, var(--accent) 40%, var(--line)); }
.logic-node.uncertain .body { stroke-dasharray: 6 4; }
.logic-node.highlight .body { stroke: var(--accent); stroke-width: 4; animation: denest-pulse .6s ease-in-out 4; }
.logic-io { display: flex; flex-direction: column; gap: 5px; margin: 0 0 .6rem; }
.logic-io div { display: flex; gap: 6px; align-items: center; font-size: 13px; }
.logic-io .data { border: 1px solid var(--line); border-radius: 999px; padding: 0 8px; font-size: 12px; color: var(--muted); white-space: nowrap; }
.logic-io a { color: var(--accent); cursor: pointer; }
.logic-style { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin: .2rem 0 .6rem; }
.logic-style button { width: 22px; height: 22px; padding: 0; border-radius: 6px; border: 1px solid var(--line); }
.logic-style button[aria-pressed="true"] { outline: 2px solid var(--accent); outline-offset: 2px; }
.logic-style button.auto { background: repeating-linear-gradient(135deg, var(--panel) 0 5px, var(--line) 5px 6px); }
.logic-style input[type=color] { width: 30px; height: 24px; padding: 0 2px; }
.layer-fade { animation: denest-fade .45s ease; }
@keyframes denest-fade { from { opacity: 0; } to { opacity: 1; } }
.node .agent-mark text { fill: #fff; font: 600 9px system-ui, sans-serif; letter-spacing: .02em; }
.node.highlight .body { stroke: var(--accent); stroke-width: 4; animation: denest-pulse .6s ease-in-out 4; }
@keyframes denest-pulse { 50% { stroke-width: 9; stroke-opacity: .45; } }
#overlay * { pointer-events: none; }
#overlay line { stroke: var(--accent); stroke-width: 2; stroke-dasharray: 5 4; }
#overlay rect { fill: var(--group); stroke: var(--accent); }
`;

const SHELL = `
<header class="topbar"><a class="denest-brand denest-brand--app" href="/app" aria-label="DeNest home"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" fill="none" aria-hidden="true" focusable="false"><defs><mask id="canvas-0" maskUnits="userSpaceOnUse" x="0" y="0" width="128" height="128"><rect width="128" height="128" fill="white"/><path d="M85 26 C115 30 115 46 89 60 C75 68 56 75 38 78" fill="none" stroke="black" stroke-width="13" stroke-linecap="round"/><path d="M13 43 C7 64 34 81 62 85" fill="none" stroke="black" stroke-width="13" stroke-linecap="round"/><path d="M115 43 C121 66 85 88 47 92" fill="none" stroke="black" stroke-width="13" stroke-linecap="round"/><path d="M18 77 C32 111 96 111 110 77" fill="none" stroke="black" stroke-width="13" stroke-linecap="round"/></mask><mask id="canvas-1" maskUnits="userSpaceOnUse" x="0" y="0" width="128" height="128"><rect width="128" height="128" fill="white"/><path d="M13 43 C7 64 34 81 62 85" fill="none" stroke="black" stroke-width="13" stroke-linecap="round"/><path d="M115 43 C121 66 85 88 47 92" fill="none" stroke="black" stroke-width="13" stroke-linecap="round"/><path d="M18 77 C32 111 96 111 110 77" fill="none" stroke="black" stroke-width="13" stroke-linecap="round"/></mask><mask id="canvas-2" maskUnits="userSpaceOnUse" x="0" y="0" width="128" height="128"><rect width="128" height="128" fill="white"/><path d="M115 43 C121 66 85 88 47 92" fill="none" stroke="black" stroke-width="13" stroke-linecap="round"/><path d="M18 77 C32 111 96 111 110 77" fill="none" stroke="black" stroke-width="13" stroke-linecap="round"/></mask><mask id="canvas-3" maskUnits="userSpaceOnUse" x="0" y="0" width="128" height="128"><rect width="128" height="128" fill="white"/><path d="M18 77 C32 111 96 111 110 77" fill="none" stroke="black" stroke-width="13" stroke-linecap="round"/></mask><mask id="canvas-4" maskUnits="userSpaceOnUse" x="0" y="0" width="128" height="128"><rect width="128" height="128" fill="white"/></mask></defs><path d="M43 26 C13 30 13 46 39 57 C47 61 54 63 61 65" stroke="currentColor" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" mask="url(#canvas-0)"/><path d="M85 26 C115 30 115 46 89 60 C75 68 56 75 38 78" stroke="currentColor" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" mask="url(#canvas-1)"/><path d="M13 43 C7 64 34 81 62 85" stroke="currentColor" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" mask="url(#canvas-2)"/><path d="M115 43 C121 66 85 88 47 92" stroke="currentColor" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" mask="url(#canvas-3)"/><path d="M18 77 C32 111 96 111 110 77" stroke="currentColor" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" mask="url(#canvas-4)"/></svg><span>DeNest</span></a>
  <div class="toolbar-group" aria-label="History">
  <select id="version" data-testid="version-select" aria-label="Version"></select>
  <button id="revert" data-testid="revert">Revert to this</button>
  <label><input type="checkbox" id="compare" data-testid="compare-toggle"> Compare with</label>
  <select id="compare-base" data-testid="compare-base" aria-label="Compare with"></select>
  </div>
  <span class="spacer"></span>
  <div class="toolbar-group" aria-label="Layout">
    <button id="fit" data-testid="fit">Fit</button>
    <button id="tidy" data-testid="tidy">Tidy</button>
  </div>
  <div class="toolbar-group" aria-label="Export">
    <button id="export-json" data-testid="export-json">JSON</button>
    <button id="export-png" data-testid="export-png">PNG</button>
  </div>
  <div class="toolbar-group" aria-label="Edits">
  <button id="undo" data-testid="undo" title="Undo (Ctrl+Z)">Undo</button>
  <button id="redo" data-testid="redo" title="Redo (Ctrl+Shift+Z)">Redo</button>
  </div>
  <button id="send" data-testid="send" class="primary">Send</button>
</header>
<div id="status" class="status" data-testid="status" role="status"></div>
<main class="body">
  <aside class="pipelines" aria-label="Project pipelines">
    <button id="toggle-pipelines" aria-expanded="true" title="Collapse pipelines">◀ <span>Pipelines</span></button>
    <div id="pipeline-content">
      <h3>Project pipelines</h3>
      <button id="new-pipeline" data-testid="new-pipeline">New pipeline</button>
      <div id="pipeline-list" role="navigation" aria-label="Pipelines"></div>
    </div>
  </aside>
  <div class="graph-space">
    <div class="graph-heading">
      <button id="title" title="Double-click to rename pipeline">Pipeline</button>
      <input id="pipeline-name" aria-label="Pipeline name" maxlength="100" hidden />
    <div id="crumbs" data-testid="crumbs"></div>
    </div>
  <div class="stage" id="stage">
  <div id="proposal-controls" class="proposal-controls" hidden>
    <button id="preview-proposal">Preview proposed graph</button>
    <button id="apply-proposal" class="primary" hidden>Apply proposal</button>
    <span id="proposal-summary"></span>
  </div>
    <svg id="canvas" data-testid="canvas" tabindex="0" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerUnits="userSpaceOnUse" markerWidth="10" markerHeight="10" orient="auto-start-reverse">
          <path d="M0,0 L10,5 L0,10 z" style="fill: var(--muted)"/>
        </marker>
        <marker id="dot" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="6" markerHeight="6">
          <circle cx="5" cy="5" r="4" style="fill: var(--changed)"/>
        </marker>
      </defs>
      <g id="world"><g id="viewport"></g><g id="overlay"></g></g>
    </svg>
    <div id="editor" hidden></div>
  </div>
  <nav class="tools" aria-label="Canvas tools">
    <button id="add-block" data-testid="add-block">Add block</button>
    <button id="add-note" data-testid="add-note">Add canvas note</button>
    <button id="group" data-testid="group">Group</button>
    <button id="ungroup" data-testid="ungroup">Ungroup</button>
    <span class="spacer"></span>
    <button id="zoom-out" data-testid="zoom-out" aria-label="Zoom out">Zoom out</button>
    <span id="zoom-label" data-testid="zoom-label">100%</span>
    <button id="zoom-in" data-testid="zoom-in" aria-label="Zoom in">Zoom in</button>
  </nav>
  </div>
  <aside class="side">
    <div id="panel" data-testid="panel">
    <div id="project-selection-area" hidden>
      <h3 id="project-selection-title">Project selection</h3>
      <button id="clear-project-selection">Back to pipeline</button>
      <p id="project-selection-summary"></p>
      <button id="group-project-items">Group</button>
      <button id="ungroup-project-items">Ungroup</button>
      <button id="delete-project-items" class="danger">Delete selection</button>
      <form id="rename-project-group" hidden><label>Group name <input id="project-group-name" maxlength="100"></label><button>Rename group</button></form>
      <div id="delete-project-confirm" hidden><p>Delete the selected pipelines and groups, including all nested contents? Pipeline history is retained for recovery.</p><button id="confirm-project-delete" class="danger">Delete selection and contents</button><button id="cancel-project-delete">Cancel</button></div>
    </div>
    <div class="sidebar-area" id="pipeline-area" aria-label="Pipeline">
    <h3 class="scope-title">Pipeline</h3>
    <div class="tabs" role="tablist" aria-label="Pipeline views">
      <button data-tab="chat" data-testid="tab-chat">Chat</button>
      <button data-tab="plan" data-testid="tab-plan">Plan</button>
      <button data-tab="notes" data-testid="tab-notes">Canvas notes</button>
      <button data-tab="manage" data-testid="tab-manage">Manage</button>
    </div>
    <div class="scope-content">
      <section data-pane="chat">
        <div id="chat-log" data-testid="chat-log"></div>
        <form id="chat-form">
          <textarea id="chat-input" data-testid="chat-input" rows="2" placeholder="Message Claude…"></textarea>
          <button data-testid="chat-send">Send</button>
        </form>
      </section>
      <section data-pane="plan" hidden>
        <div id="plan-body" data-testid="plan-body"></div>
        <button id="request-plan" data-testid="request-plan">Write plan for this version</button>
        <button id="approve" data-testid="approve" class="primary">Approve plan</button>
        <label class="review-setting"><input type="checkbox" id="start-before-approval"> Let the agent start on agreed items before I approve the whole plan</label>
        <h4 class="review-title">Review</h4>
        <div id="review-list" data-testid="review-list"></div>
      </section>
      <section data-pane="notes" hidden><ul id="notes-list" data-testid="notes-list"></ul></section>
      <section data-pane="manage" hidden>
        <h3>Manage pipeline</h3>
        <p>Double-click the name above the graph to rename this pipeline.</p>
        <button id="delete-pipeline" class="danger">Delete pipeline</button>
        <div id="delete-pipeline-confirm" hidden>
          <p>Remove this pipeline from the project? Saved history is retained for recovery.</p>
          <button id="confirm-delete-pipeline" class="danger">Delete</button>
          <button id="cancel-delete-pipeline">Cancel</button>
        </div>
      </section>
    </div>
    </div>
    <div class="sidebar-area" id="selection-area" aria-label="Selection" hidden>
      <h3 class="scope-title" id="selection-title"></h3>
      <button id="back-to-pipeline">← Back to pipeline</button>
      <div class="tabs" role="tablist" aria-label="Selection views">
        <button data-tab="details" data-testid="tab-details">Details</button>
        <button data-tab="blocknotes" data-testid="tab-blocknotes">Notes</button>
        <button data-tab="sub" data-testid="tab-sub">Sub-pipeline</button>
      </div>
      <div class="scope-content">
      <section data-pane="details" hidden><div id="details" data-testid="details"></div><div id="item-review" data-testid="item-review"></div></section>
      <section data-pane="blocknotes" hidden><div id="block-notes" hidden></div></section>
      <section data-pane="sub" hidden><div id="sub" data-testid="sub"></div></section>
      </div>
    </div>
    </div>
  </aside>
</main>`;

function mdToHtml(md) {
  const inline = (t) => esc(t).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  let html = '';
  let inList = false;
  for (const line of String(md ?? '').split('\n')) {
    const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
    if (bullet) {
      if (!inList) { html += '<ul>'; inList = true; }
      html += `<li>${inline(bullet[1])}</li>`;
      continue;
    }
    if (inList) { html += '</ul>'; inList = false; }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) html += `<h${Math.min(4, h[1].length + 2)}>${inline(h[2])}</h${Math.min(4, h[1].length + 2)}>`;
    else if (line.trim()) html += `<p>${inline(line)}</p>`;
  }
  return inList ? `${html}</ul>` : html;
}

export function mountApp(root, model, sync) {
  root.innerHTML = SHELL;
  const style = document.createElement('style');
  style.textContent = SVG_CSS;
  document.head.appendChild(style);
  const $ = (sel) => root.querySelector(sel);
  const iconButtons = {'add-block':'block','add-note':'note',group:'group',ungroup:'ungroup','zoom-in':'plus','zoom-out':'minus',fit:'fit',tidy:'tidy','export-json':'download','export-png':'download',undo:'undo',redo:'redo',send:'send','new-pipeline':'plus','request-plan':'plan',approve:'plan'};
  for (const [id,name] of Object.entries(iconButtons)) {
    const button=$('#'+id), label=button.textContent;
    button.title ||= label;
    button.setAttribute('aria-label',label);
    button.innerHTML=icon(name)+(button.closest('.tools')?'':`<span>${esc(label)}</span>`);
  }
  for(const button of root.querySelectorAll('.tabs button')) button.insertAdjacentHTML('afterbegin',icon({chat:'chat',plan:'plan',notes:'note',manage:'settings',details:'settings',sub:'group'}[button.dataset.tab]));
  const svg = $('#canvas');
  const world = $('#world');
  const viewport = $('#viewport');
  const overlay = $('#overlay');
  const editor = $('#editor');
  const expandedMessages = new Set();
  let workspace = null;
  const ui = { tab: 'plan', compareWith: null, drag: null, flash: null, fitted: false, detailsKey: null, pick: null };
  let lastPipeline = null;
  $('#toggle-pipelines').onclick = () => {
    const collapsed = $('.pipelines').classList.toggle('collapsed');
    $('#pipeline-content').hidden = collapsed;
    $('#toggle-pipelines').setAttribute('aria-expanded', String(!collapsed));
    $('#toggle-pipelines').title = collapsed ? 'Expand pipelines' : 'Collapse pipelines';
    $('#toggle-pipelines').innerHTML = collapsed ? '▶' : '◀ <span>Pipelines</span>';
  };
  $('#new-pipeline').onclick = () => sync.createPipeline();
  const collapsedGroups=new Set();
  let draggedProjectItems=[];
  $('#pipeline-list').onclick = e => {
    const toggle=e.target.closest('[data-collapse-group]');
    if(toggle){const id=toggle.dataset.collapseGroup;collapsedGroups.has(id)?collapsedGroups.delete(id):collapsedGroups.add(id);renderPipelines();return;}
    const button=e.target.closest('[data-project-item]');if(!button)return;
    const id=button.dataset.projectItem,p=sync.state.project;
    $('#delete-project-confirm').hidden=true;
    if(e.ctrlKey||e.metaKey||e.shiftKey){const selected=new Set(p.selection);selected.has(id)?selected.delete(id):selected.add(id);sync.selectProjectItems([...selected]);}
    else if(button.dataset.pipeline)sync.switchPipeline(id);
    else sync.selectProjectItems([id]);
  };
  $('#pipeline-list').ondragstart=e=>{
    const row=e.target.closest('[data-project-item]');if(!row||sync.state.project.busy)return e.preventDefault();
    const id=row.dataset.projectItem;draggedProjectItems=sync.state.project.selection.includes(id)?[...sync.state.project.selection]:[id];
    e.dataTransfer.setData('text/plain',id);e.dataTransfer.effectAllowed='move';
  };
  $('#pipeline-list').ondragend=()=>{draggedProjectItems=[];};
  $('#pipeline-list').ondragover=e=>{if(draggedProjectItems.length&&e.target.closest('[data-drop-group]')){e.preventDefault();e.dataTransfer.dropEffect='move';}};
  $('#pipeline-list').ondrop=async e=>{
    const target=e.target.closest('[data-drop-group]');if(!target||!draggedProjectItems.length)return;
    e.preventDefault();const ids=draggedProjectItems;draggedProjectItems=[];
    await sync.moveProjectItems(ids,target.dataset.dropGroup||null);
  };
  $('#clear-project-selection').onclick=()=>sync.selectProjectItems([]);
  $('#group-project-items').innerHTML=icon('group')+' Group';
  $('#ungroup-project-items').innerHTML=icon('ungroup')+' Ungroup';
  $('#delete-project-items').innerHTML=icon('trash')+' Delete selection';
  $('#group-project-items').onclick=()=>sync.groupProjectItems();
  $('#ungroup-project-items').onclick=()=>sync.ungroupProjectItems();
  $('#delete-project-items').onclick=()=>{$('#delete-project-confirm').hidden=false;};
  $('#cancel-project-delete').onclick=()=>{$('#delete-project-confirm').hidden=true;};
  $('#confirm-project-delete').onclick=async()=>{await sync.deleteProjectItems();$('#delete-project-confirm').hidden=true;};
  $('#rename-project-group').onsubmit=e=>{e.preventDefault();sync.renameProjectGroup(sync.state.project.selection[0],$('#project-group-name').value);};
  const renameInput=$('#pipeline-name');
  function beginRename() {
    if(sync.state.mode!=='live' || sync.state.project?.busy) return;
    renameInput.value=sync.state.meta?.title ?? '';
    $('#title').hidden=true; renameInput.hidden=false; renameInput.focus(); renameInput.select();
  }
  async function finishRename(save) {
    if(renameInput.hidden) return;
    const name=renameInput.value.trim();
    renameInput.hidden=true; $('#title').hidden=false;
    if(save && name && name!==sync.state.meta?.title) await sync.renamePipeline(name);
  }
  $('#title').ondblclick=beginRename;
  $('#title').onkeydown=e=>{if(e.key==='Enter' || e.key==='F2'){e.preventDefault();beginRename();}};
  renameInput.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();finishRename(true);} if(e.key==='Escape'){e.preventDefault();finishRename(false);}};
  renameInput.onblur=()=>finishRename(true);
  $('#delete-pipeline').onclick = () => { $('#delete-pipeline-confirm').hidden = false; };
  $('#cancel-delete-pipeline').onclick = () => { $('#delete-pipeline-confirm').hidden = true; };
  $('#confirm-delete-pipeline').onclick = async () => { await sync.deletePipeline(); $('#delete-pipeline-confirm').hidden = true; };
  function renderPipelines() {
    const p = sync.state.project;
    if (!p) return;
    const disabled = sync.state.mode !== 'live' || p.busy;
    const rows = p.pipelines.filter(item=>!item.deleted);
    const all=[...(p.groups??[]).map(g=>({...g,isGroup:true})),...rows], seen=new Set();
    const draw=(parent=null,depth=0)=>all.filter(item=>(p.parents?.[item.id]??null)===parent).map(item=>{
      if(seen.has(item.id))return '';seen.add(item.id);
      const selected=p.selection?.includes(item.id),group=item.isGroup;
      return `<div class="project-tree-row" style="padding-left:${depth*12}px">${group?`<button data-collapse-group="${esc(item.id)}" aria-label="${collapsedGroups.has(item.id)?'Expand':'Collapse'} ${esc(item.title)}" aria-expanded="${!collapsedGroups.has(item.id)}">${icon(collapsedGroups.has(item.id)?'right':'down')}</button>`:''}<button draggable="${!disabled}" data-project-item="${esc(item.id)}" ${group?`data-drop-group="${esc(item.id)}"`:`data-pipeline="${esc(item.id)}"`} aria-pressed="${!!selected}" aria-current="${!group&&item.id===p.activeId}" ${disabled?'disabled':''}>${group?icon('group'):''}${esc(item.title)}</button></div>${group&&!collapsedGroups.has(item.id)?draw(item.id,depth+1):''}`;
    }).join('');
    const html=draw()+'<div class="project-root-drop" data-drop-group="">Drop here to move out of a group</div>';
    if ($('#pipeline-list').innerHTML !== html) $('#pipeline-list').innerHTML=html;
    for (const id of ['new-pipeline','pipeline-name','confirm-delete-pipeline']) $('#'+id).disabled=disabled;
    $('#delete-pipeline').disabled=disabled || ['claude_working','executing'].includes(sync.state.meta?.status);
    if (p.activeId !== lastPipeline) {
      touchGestures.cancel();ui.touchMulti=false;touchSelectionDone.hidden=true;
      lastPipeline=p.activeId; ui.fitted=false; ui.compareWith=null; ui.detailsKey=null; ui.drag=null; ui.pick=null; ui.layer=null; ui.openPhases=new Set();
      $('#compare').checked=false; $('#chat-input').value=''; $('#delete-pipeline-confirm').hidden=true;
      editor.hidden=true;
      renameInput.hidden=true; $('#title').hidden=false;
    }
    if(document.activeElement !== $('#pipeline-name')) $('#pipeline-name').value=rows.find(item=>item.id===p.activeId)?.title ?? '';
  }

  const st = () => model.getState();
  const level = () => getLevel(st().graph, st().view.level) ?? st().graph;

  function flash(msg) {
    ui.flash = msg;
    renderStatus();
    setTimeout(() => { if (ui.flash === msg) { ui.flash = null; renderStatus(); } }, 3000);
  }
  function act(cmd) {
    const r = model.dispatch(cmd);
    if (r?.error) flash(r.error);
    return r;
  }
  const toWorld = (e) => {
    const r = svg.getBoundingClientRect();
    const { zoom, panX, panY } = st().view;
    return { x: (e.clientX - r.left - panX) / zoom, y: (e.clientY - r.top - panY) / zoom };
  };
  const viewCenter = () => {
    const { zoom, panX, panY } = st().view;
    return { x: (svg.clientWidth / 2 - panX) / zoom, y: (svg.clientHeight / 2 - panY) / zoom };
  };
  const hitAt = (e) => document.elementFromPoint(e.clientX, e.clientY)?.closest?.('#viewport [data-kind]') ?? null;
  const fit = () => (inLogic() ? fitLogic() : inFlow() ? fitFlow() : model.fitView(svg.clientWidth, svg.clientHeight));

  // ---------- layers: Flow (what happens, in order) and Calls (who calls whom) ----------
  // Both are drawn over the same floor. Flow comes from the engine and is read-mostly: select, open, plan and send
  // work there; adding or moving blocks happens in Calls.
  const flowOf = (graph, key) => getLevel(graph, key)?.layers?.flow ?? null;
  // Logic (the default when a map has it): steps as blocks, the data between them as named arrows.
  // A level with nothing on it yet is drawn in Logic too: its layer is made by the first block added there.
  const BLANK_LOGIC = Object.freeze({ nodes: [], edges: [], groups: [], laidOut: true });
  const logicOf = (graph, key) => { const lv = getLevel(graph, key); return lv?.layers?.logic ?? (lv && !lv.nodes?.length && !Object.keys(lv.layers ?? {}).length ? BLANK_LOGIC : null); };
  const layerKey = () => `denest-layer:${sync.state.project?.activeId ?? 'main'}`;
  function currentLayer() {
    // Decide once the map has loaded: an empty draft has no Logic or Flow yet.
    if (!ui.layer && !sync.state.loaded) return 'logic';
    if (!ui.layer) {
      let saved = null;
      try { saved = localStorage.getItem(layerKey()); } catch { /* storage blocked */ }
      const graph = st().graph;
      ui.layer = ['calls', 'flow', 'logic'].includes(saved) ? saved
        : logicOf(graph, ROOT) && graph.defaultLayer !== 'flow' ? 'logic' : flowOf(graph, ROOT) ? 'flow' : 'calls';
    }
    return ui.layer;
  }
  const inFlow = () => currentLayer() === 'flow' && !!flowOf(st().graph, st().view.level) && !ui.compareWith;
  const inLogic = () => currentLayer() === 'logic' && !!logicOf(st().graph, st().view.level);
  const logicNode = id => inLogic() ? logicOf(st().graph, st().view.level).nodes.find(n => n.id === id) ?? null : null;
  const logicRoomOf = id => logicOf(st().graph, st().view.level)?.nodes.find(n => n.id === id)?.room ?? null;
  const logicEdge = id => inLogic() ? logicOf(st().graph, st().view.level).edges.find(e => e.id === id) ?? null : null;
  const logicGroup = id => inLogic() ? (logicOf(st().graph, st().view.level).groups ?? []).find(g => g.id === id) ?? null : null;
  const flowGroup = id => inFlow() ? (flowOf(st().graph, st().view.level)?.groups ?? []).find(g => g.id === id) ?? null : null;
  const anyGroup = id => logicGroup(id) ?? flowGroup(id);
  const groupLayer = id => logicGroup(id) ? 'logic' : flowGroup(id) ? 'flow' : null;
  ui.openPhases = new Set();
  const flowCache = new WeakMap();
  // Steps left to right in the order they run, wrapping every few columns so a long floor stays on screen.
  function flowPositions(nodes, edges) {
    const ids = new Set(nodes.map(n => n.id)), incoming = new Map(nodes.map(n => [n.id, []])), order = new Map(nodes.map((n, i) => [n.id, i]));
    for (const e of edges) if (ids.has(e.from) && ids.has(e.to) && order.get(e.from) < order.get(e.to)) incoming.get(e.to).push(e.from);
    const depth = new Map();
    for (const n of nodes) depth.set(n.id, Math.max(0, ...incoming.get(n.id).map(p => (depth.get(p) ?? 0) + 1)));
    const columns = nodes.length > 10 ? 8 : 99, used = new Map(), rows = new Map();
    const bandHeight = band => Math.max(1, ...[...used].filter(([key]) => key.startsWith(band + ':')).map(([, count]) => count));
    const placed = nodes.map(n => {
      const d = depth.get(n.id), band = Math.floor(d / columns), column = d % columns, slot = `${band}:${column}`;
      const row = used.get(slot) ?? 0;
      used.set(slot, row + 1);
      rows.set(n.id, { band, column, row });
      return n;
    });
    const bandTop = [], gap = 70;
    let y = 40;
    for (let band = 0; band <= Math.max(0, ...[...rows.values()].map(r => r.band)); band++) { bandTop[band] = y; y += bandHeight(band) * 96 + gap; }
    return placed.map(n => { const r = rows.get(n.id); return { ...n, x: 40 + r.column * 240, y: bandTop[r.band] + r.row * 96 }; });
  }
  // The visible Flow: closed phases stand in for their steps; lines are rerouted to them.
  function flowView(layer) {
    const signature = [...ui.openPhases].sort().join(',');
    let cache = flowCache.get(layer);
    if (!cache) flowCache.set(layer, cache = new Map());
    if (cache.has(signature)) return cache.get(signature);
    const phases = layer.groups.filter(g => g.kind === 'phase'), hiddenBy = new Map();
    for (const g of phases) if (g.collapsed !== false && !ui.openPhases.has(g.id)) for (const m of g.members) if (!hiddenBy.has(m)) hiddenBy.set(m, g);
    const order = new Map(layer.nodes.map((n, i) => [n.id, i]));
    const nodes = layer.nodes.filter(n => !hiddenBy.has(n.id)).map(n => ({ ...n }));
    for (const g of phases) if ([...hiddenBy.values()].includes(g)) nodes.push({ id: g.id, label: g.label, kind: 'phase', phase: g, steps: g.members.length, desc: `${g.members.length} steps. Double-click to open this phase.` });
    const at = n => n.phase ? Math.min(...n.phase.members.map(m => order.get(m) ?? 1e9)) : order.get(n.id);
    nodes.sort((a, b) => at(a) - at(b));
    const toShown = id => hiddenBy.get(id)?.id ?? id, seen = new Set(), edges = [];
    for (const e of layer.edges) {
      const from = toShown(e.from), to = toShown(e.to);
      if (from === to || seen.has(from + '>' + to)) continue;
      seen.add(from + '>' + to);
      edges.push({ ...e, from, to });
    }
    const positioned = flowPositions(nodes, edges);
    // A frame around steps that sit in a closed phase frames that phase instead.
    const frames = layer.groups.filter(g => g.kind !== 'phase' || ui.openPhases.has(g.id) || g.collapsed === false)
      .filter(g => !(g.kind !== 'phase' && g.members.every(m => hiddenBy.has(m)) && new Set(g.members.map(m => hiddenBy.get(m))).size === 1)) // wholly inside one closed phase
      .map(g => ({ ...g, members: [...new Set(g.members.map(m => hiddenBy.has(m) && hiddenBy.get(m) !== g ? hiddenBy.get(m).id : m).filter(m => !hiddenBy.has(m) || hiddenBy.get(m) === g))] })).filter(g => g.members.length);
    // Nested frames: an outer frame gets more room and its label sits above the inner ones.
    for (const f of frames) f.depth = frames.filter(o => o !== f && o.members.length > f.members.length && f.members.every(m => o.members.includes(m))).length;
    const deepest = Math.max(0, ...frames.map(f => f.depth));
    for (const f of frames) f.pad = 14 + (deepest - f.depth) * 18;
    const view = { nodes: positioned, edges, frames, byId: new Map(positioned.map(n => [n.id, n])) };
    cache.set(signature, view);
    return view;
  }
  function fitFlow() {
    const layer = flowOf(st().graph, st().view.level);
    if (!layer) return model.fitView(svg.clientWidth, svg.clientHeight);
    const { nodes } = flowView(layer);
    if (!nodes.length) return;
    const minX = Math.min(...nodes.map(n => n.x)), minY = Math.min(...nodes.map(n => n.y)) - 30;
    const maxX = Math.max(...nodes.map(n => n.x + nodeWidth(n))), maxY = Math.max(...nodes.map(n => n.y + nodeHeight(n)));
    const pad = 40, zoom = Math.max(0.2, Math.min(1, (svg.clientWidth - 2 * pad) / (maxX - minX), (svg.clientHeight - 2 * pad) / (maxY - minY)));
    model.setViewport({ zoom, panX: (svg.clientWidth - (maxX - minX) * zoom) / 2 - minX * zoom, panY: (svg.clientHeight - (maxY - minY) * zoom) / 2 - minY * zoom });
  }
  // Where each function's box is on screen now, so switching layers can glide boxes to their new places.
  const roomScreens = () => new Map([...viewport.querySelectorAll('[data-room]')].map(el => { const r = el.getBoundingClientRect(); return [el.dataset.room, { x: r.left + r.width / 2, y: r.top + r.height / 2 }]; }));
  function glideFrom(before) {
    const zoom = st().view.zoom;
    for (const el of viewport.querySelectorAll('[data-room]')) {
      const from = before.get(el.dataset.room), match = /translate\(([-\d.]+),\s*([-\d.]+)\)/.exec(el.getAttribute('transform') ?? '');
      if (!match) continue;
      if (!from) { el.classList.add('layer-fade'); continue; }
      const r = el.getBoundingClientRect(), x = Number(match[1]), y = Number(match[2]);
      el.style.transition = 'none';
      el.style.transform = `translate(${x + (from.x - (r.left + r.width / 2)) / zoom}px, ${y + (from.y - (r.top + r.height / 2)) / zoom}px)`;
      el.getBoundingClientRect();
      requestAnimationFrame(() => { el.style.transition = 'transform .45s ease'; el.style.transform = `translate(${x}px, ${y}px)`; });
      setTimeout(() => { el.style.transition = ''; el.style.transform = ''; }, 650);
    }
    viewport.querySelectorAll('.edge').forEach(el => el.classList.add('layer-fade'));
  }
  function switchLayer(to) {
    if (to === currentLayer()) return;
    if (to === 'flow' && !flowOf(st().graph, st().view.level)) { flash('Flow is not available here yet: map this flow again to get it'); return; }
    if (to === 'logic' && !logicOf(st().graph, st().view.level)) { flash('Logic is not available here yet: map this flow again to get it'); return; }
    const before = roomScreens();
    ui.layer = to;
    try { localStorage.setItem(layerKey(), to); } catch { /* storage blocked */ }
    const selected = st().selection[0];
    model.select([]);
    fit();
    render();
    requestAnimationFrame(() => glideFrom(before));
    if (selected) {
      // Keep the same function selected in the other layer when it is shown there.
      const room = flowRoomOf(selected) ?? logicRoomOf(selected) ?? callsRoomOf(selected), twin = room && roomBox(room);
      if (twin) model.select([twin]);
    }
  }
  const callsRoomOf = id => findItem(st().graph, st().view.level, 'node', id)?.engine?.unit ?? null;
  const flowRoomOf = id => flowOf(st().graph, st().view.level)?.nodes.find(n => n.id === id)?.room ?? null;
  // The box for a function in the layer shown now: its Calls box, or its first Flow appearance.
  function roomBox(room) {
    if (inLogic()) return logicOf(st().graph, st().view.level).nodes.find(n => n.room === room)?.id ?? null;
    if (inFlow()) { const view = flowView(flowOf(st().graph, st().view.level)); return view.nodes.find(n => n.room === room)?.id ?? null; }
    return level().nodes.find(n => n.engine?.unit === room)?.id ?? null;
  }
  const flowNode = id => inFlow() ? flowView(flowOf(st().graph, st().view.level)).byId.get(id) ?? null : null;
  const layerSwitch = document.createElement('div');
  layerSwitch.className = 'layer-switch'; layerSwitch.setAttribute('role', 'tablist'); layerSwitch.setAttribute('aria-label', 'Layer');
  layerSwitch.innerHTML = '<button type="button" data-layer="logic" title="Logic: the steps and the data between them (L)">Logic</button><button type="button" data-layer="flow" title="Flow: what happens, in order (L)">Flow</button><button type="button" data-layer="calls" title="Calls: who calls whom (L)">Calls</button>';
  layerSwitch.onclick = e => { const to = e.target.closest('[data-layer]')?.dataset.layer; if (to) switchLayer(to); };
  const layersHere = () => ['logic', 'flow', 'calls'].filter(name => name === 'calls' || (name === 'flow' ? flowOf : logicOf)(st().graph, st().view.level));
  document.addEventListener('keydown', e => {
    if (e.key.toLowerCase() !== 'l' || e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.('input, textarea, select')) return;
    const here = layersHere(), shown = inLogic() ? 'logic' : inFlow() ? 'flow' : 'calls';
    switchLayer(here[(here.indexOf(shown) + 1) % here.length]);
  });
  function renderLayerSwitch() {
    const here = layersHere(), shown = inLogic() ? 'logic' : inFlow() ? 'flow' : 'calls';
    const titles = { logic: 'Logic: the steps and the data between them (L)', flow: 'Flow: what happens, in order (L)', calls: 'Calls: who calls whom (L)' };
    for (const button of layerSwitch.querySelectorAll('[data-layer]')) {
      const name = button.dataset.layer, available = here.includes(name);
      button.setAttribute('aria-selected', String(name === shown));
      button.disabled = !available;
      button.title = available ? titles[name] : `${name === 'logic' ? 'Logic' : 'Flow'} is not available here: map this flow again to get it`;
    }
  }
  // Flow draws its own boxes: steps, either/or diamonds, closed phases, loop and "inside" frames, dashed when unsure.
  function renderFlow(layer, key, state) {
    const view = flowView(layer), sel = new Set(state.selection);
    const planned = new Map();
    const plan = sync.state.plans?.[sync.state.meta?.currentVersion];
    (plan?.steps ?? []).forEach((step, i) => (step.implements ?? []).forEach(id => { const room = callsRoomOf(id); if (room) planned.set(room, i + 1); }));
    const notesOf = room => level().nodes.find(n => n.engine?.unit === room)?.blockNotes?.length ?? 0;
    let out = '';
    for (const g of [...view.frames].sort((a, b) => a.depth - b.depth)) {
      const inner = groupBox(g, view.byId);
      if (!inner) continue;
      const extra = g.pad - 16, b = { x: inner.x - extra, y: inner.y - extra, w: inner.w + 2 * extra, h: inner.h + 2 * extra };
      const fLook = g.style ?? {}, fStyle = [fLook.bg ? `fill:${esc(fLook.bg)};fill-opacity:.35` : '', fLook.border ? `stroke:${esc(fLook.border)}` : ''].filter(Boolean).join(';');
      out += `<g class="group flow-frame frame-${esc(g.kind ?? 'group')}${g.removed ? ' removed' : ''}${st().selection.includes(g.id) ? ' selected' : ''}" data-id="${esc(g.id)}" data-kind="group" data-flow="1" data-testid="frame-${esc(g.id)}"><title>${esc(g.desc || g.label)}</title><rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="12"${fStyle ? ` style="${fStyle}"` : ''}/><text x="${b.x + 10}" y="${b.y + 18}">${esc(clip(g.label, 44))}</text>${g.kind === 'phase' ? `<text class="phase-close" data-phase-close="${esc(g.id)}" x="${b.x + b.w - 12}" y="${b.y + 18}" text-anchor="end">close ▴</text>` : ''}</g>`;
    }
    for (const e of view.edges) {
      const a = view.byId.get(e.from), b = view.byId.get(e.to);
      if (!a || !b) continue;
      const back = b.x <= a.x && b.y <= a.y;
      const [x1, y1, x2, y2] = back ? [a.x + nodeWidth(a) / 2, a.y + nodeHeight(a), b.x + nodeWidth(b) / 2, b.y] : edgePoints(a, b);
      const mx = (x1 + x2) / 2, skip = e.kind === 'skip' && Math.abs(y1 - y2) < 4;
      const path = skip ? `M${x1},${y1} C${x1 + 40},${y1 - 70} ${x2 - 40},${y2 - 70} ${x2},${y2}` : back ? `M${x1},${y1} C${x1},${y1 + 40} ${x2},${y2 - 40} ${x2},${y2}` : `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`;
      const ly = skip ? y1 - 52 : (y1 + y2) / 2 - 8;
      out += `<g class="edge flow-edge kind-${esc(e.kind ?? 'then')}${a.uncertain || b.uncertain ? ' cross' : ''}" data-testid="flow-edge-${esc(e.id)}"><path class="line" d="${path}" marker-end="url(#arrow)"/>${e.label && e.label !== 'starts' ? `<text x="${mx}" y="${ly}" text-anchor="middle">${esc(clip(e.label, 24))}</text>` : ''}</g>`;
    }
    for (const n of view.nodes) {
      const w = nodeWidth(n), h = nodeHeight(n), notes = n.room ? notesOf(n.room) : 0, step = n.room && planned.get(n.room);
      const shape = n.kind === 'decision' ? `<polygon class="body" points="${w / 2},0 ${w},${h / 2} ${w / 2},${h} 0,${h / 2}"/>`
        : n.kind === 'phase' ? `<rect class="body phase-back" x="6" y="-6" width="${w}" height="${h}" rx="10"/><rect class="body" width="${w}" height="${h}" rx="10"/>`
        : `<rect class="body" width="${w}" height="${h}" rx="10"/>`;
      const label = n.kind === 'phase' ? `▸ ${n.label}` : n.label;
      out += `<g class="node flow-node kind-${esc(n.kind)}${sel.has(n.id) ? ' selected' : ''}${n.uncertain ? ' uncertain' : ''}${n.library ? ' library' : ''}${step ? ' plan-target' : ''}${ui.highlight === n.id ? ' highlight' : ''}" data-id="${esc(n.id)}" data-kind="node" data-flow="1"${n.room ? ` data-room="${esc(n.room)}"` : ''}${n.phase ? ` data-phase="${esc(n.id)}"` : ''} tabindex="0" role="button" aria-label="${esc(n.label)}" data-testid="flow-${esc(n.id)}" transform="translate(${n.x},${n.y})">${shape}<text class="label" x="${w / 2}" y="${h / 2 + (n.kind === 'phase' ? 0 : 5)}" text-anchor="middle">${esc(clip(label, n.kind === 'decision' ? 18 : 24))}</text>${n.kind === 'phase' ? `<text class="badge" x="${w / 2}" y="${h / 2 + 16}" text-anchor="middle">${n.steps} steps</text>` : ''}${n.child ? `<text class="badge" x="${w - 16}" y="16">⧉</text>` : n.expandable ? `<text class="badge" x="${w - 16}" y="16">▹</text>` : ''}${step ? `<g class="plan-step"><circle cx="${w}" cy="0" r="10"/><text x="${w}" y="4" text-anchor="middle">${step}</text></g>` : ''}${notes ? `<g class="note-count"><title>${notes} notes on this function</title><rect x="8" y="-9" width="32" height="18" rx="9"/><text x="24" y="4" text-anchor="middle">${notes}</text></g>` : ''}</g>`;
    }
    // Canvas notes for this level (such as what DeNest could not see) show in Flow too, above the steps.
    const top = Math.min(40, ...view.nodes.map(n => n.y)) - 20;
    for (const note of state.graph.notes.filter(item => item.level === key)) {
      const w = noteWidth(note), h = noteHeight(note), lines = wrapText(note.text, Math.max(12, Math.floor((w - 20) / 7))).map((line, i) => `<text x="10" y="${22 + i * 18}">${esc(line)}</text>`).join('');
      out += `<g class="note${note.status === 'resolved' ? ' resolved' : ''}" transform="translate(40,${top - h})"><rect width="${w}" height="${h}" rx="6"/>${lines}</g>`;
    }
    world.setAttribute('transform', `translate(${state.view.panX},${state.view.panY}) scale(${state.view.zoom})`);
    viewport.innerHTML = out;
  }
  // ---------- Logic: blocks are steps, arrows are the data between them (named), placed by the server ----------
  const logicSize = n => (n.w && n.h) ? { w: n.w, h: n.h } : ['input', 'portal', 'result', 'error'].includes(n.kind) ? { w: 180, h: 44 } : { w: 210, h: 60 };
  const logicFallback = new WeakMap();
  // Positions: the server's; a level saved before layout ran gets simple columns by how far each block is from the start.
  function logicPlaced(layer) {
    if (layer.laidOut) return layer;
    let placed = logicFallback.get(layer);
    if (placed) return placed;
    const rank = new Map(layer.nodes.map(n => [n.id, 0]));
    for (let i = 0; i < layer.nodes.length; i++) for (const e of layer.edges) if (e.kind !== 'loop' && rank.get(e.to) <= rank.get(e.from)) rank.set(e.to, rank.get(e.from) + 1);
    const rows = new Map(), nodes = layer.nodes.map(n => { const r = rank.get(n.id), row = rows.get(r) ?? 0; rows.set(r, row + 1); return { ...n, ...logicSize(n), x: r * 300, y: row * 100 }; });
    const byId = new Map(nodes.map(n => [n.id, n]));
    const edges = layer.edges.map(e => { const a = byId.get(e.from), b = byId.get(e.to); if (!a || !b) return { ...e, points: [] };
      const x1 = a.x + a.w, y1 = a.y + a.h / 2, x2 = b.x, y2 = b.y + b.h / 2, mx = (x1 + x2) / 2; return { ...e, points: [[x1, y1], [mx, y1], [mx, y2], [x2, y2]] }; });
    const groups = layer.groups.map(g => { const ms = g.members.map(m => byId.get(m)).filter(Boolean); if (!ms.length) return g;
      const x = Math.min(...ms.map(n => n.x)) - 22, y = Math.min(...ms.map(n => n.y)) - 36; return { ...g, x, y, w: Math.max(...ms.map(n => n.x + n.w)) + 22 - x, h: Math.max(...ms.map(n => n.y + n.h)) + 22 - y }; });
    placed = { ...layer, nodes, edges, groups };
    logicFallback.set(layer, placed);
    return placed;
  }
  function fitLogic() {
    const layer = logicOf(st().graph, st().view.level);
    if (!layer) return model.fitView(svg.clientWidth, svg.clientHeight);
    const { nodes, groups } = logicPlaced(layer);
    const boxes = [...nodes.map(n => ({ x: n.x, y: n.y, ...logicSize(n) })), ...groups.filter(g => g.w).map(g => ({ x: g.x, y: g.y - 14, w: g.w, h: g.h + 14 }))];
    if (!boxes.length) return;
    const minX = Math.min(...boxes.map(b => b.x)), minY = Math.min(...boxes.map(b => b.y)) - 20;
    const maxX = Math.max(...boxes.map(b => b.x + b.w)), maxY = Math.max(...boxes.map(b => b.y + b.h));
    const pad = 48, zoom = Math.max(0.2, Math.min(1, (svg.clientWidth - 2 * pad) / (maxX - minX), (svg.clientHeight - 2 * pad) / (maxY - minY)));
    model.setViewport({ zoom, panX: (svg.clientWidth - (maxX - minX) * zoom) / 2 - minX * zoom, panY: (svg.clientHeight - (maxY - minY) * zoom) / 2 - minY * zoom });
  }
  const roundedPath = (points, r = 10) => {
    const p = points.map(([x, y]) => ({ x, y }));
    if (p.length < 2) return '';
    let d = `M${p[0].x},${p[0].y}`;
    for (let i = 1; i < p.length - 1; i++) {
      const a = p[i - 1], b = p[i], c = p[i + 1], d1 = Math.hypot(b.x - a.x, b.y - a.y) || 1, d2 = Math.hypot(c.x - b.x, c.y - b.y) || 1, rr = Math.min(r, d1 / 2, d2 / 2);
      d += ` L${b.x + (a.x - b.x) * rr / d1},${b.y + (a.y - b.y) * rr / d1} Q${b.x},${b.y} ${b.x + (c.x - b.x) * rr / d2},${b.y + (c.y - b.y) * rr / d2}`;
    }
    const z = p.at(-1);
    return d + ` L${z.x - 3},${z.y}`;
  };
  // Where an arrow's name sits: on a straight run of its own line, clear of arrowheads, blocks and other names.
  // Tries the middle, then a third and two thirds of each run, horizontal runs first; else the least crowded spot.
  function pillAt(points, text, taken) {
    const width = text.length * 6.3 + 16, height = 18;
    const hits = (x, y) => taken.reduce((sum, r) => sum + (x - width / 2 < r.x + r.w && x + width / 2 > r.x && y - height / 2 < r.y + r.h && y + height / 2 > r.y ? 1 : 0), 0);
    const spots = [];
    for (let i = 1; i < points.length; i++) {
      const [ax, ay] = points[i - 1], [bx, by] = points[i], len = Math.hypot(bx - ax, by - ay), flat = ay === by;
      // Keep the name away from both ends of the run (the arrowhead and the bend).
      const room = flat ? len - width - 28 : len - height - 28;
      if (room < 0) continue;
      for (const t of [0.5, 0.3, 0.7, 0.2, 0.8]) {
        const along = (flat ? width / 2 : height / 2) + 14 + room * t, x = ax + (bx - ax) * along / len, y = ay + (by - ay) * along / len;
        spots.push({ x, y, score: hits(x, y) * 10 + (flat ? 0 : 1) + Math.abs(t - 0.5) });
      }
    }
    if (!spots.length) { const [ax, ay] = points[0] ?? [0, 0], [bx, by] = points.at(-1) ?? [0, 0]; spots.push({ x: (ax + bx) / 2, y: (ay + by) / 2, score: 0 }); }
    const best = spots.sort((a, b) => a.score - b.score)[0];
    taken.push({ x: best.x - width / 2 - 3, y: best.y - height / 2 - 2, w: width + 6, h: height + 4 });
    return { x: best.x, y: best.y, width };
  }
  // An arrow whose end block was moved is drawn again here: out of its block's right side, into the other's left side,
  // around both when it has to go back.
  function routeLogic(a, b, e) {
    const port = (n, list, side) => { const i = Math.max(0, (list ?? []).indexOf(e.label)), count = Math.max(1, (list ?? []).length); return n.y + n.h * (i + 1) / (count + 1); };
    const sx = a.x + a.w, sy = port(a, a.outs), ex = b.x, ey = port(b, b.ins);
    if (ex - sx >= 40) { const mx = Math.round((sx + ex) / 2); return [[sx, sy], [mx, sy], [mx, ey], [ex, ey]]; }
    const below = Math.max(a.y + a.h, b.y + b.h) + 28;
    return [[sx, sy], [sx + 20, sy], [sx + 20, below], [ex - 20, below], [ex - 20, ey], [ex, ey]];
  }
  const EDGE_DASH = { solid: 'none', dashed: '7 5', dotted: '1.5 5' };
  const GROUP_WORD = { loop: ['↻', 'Repeats'], branch: ['⑂', 'Either / or'], path: ['→', 'One path'], together: ['∥', 'Runs together'], try: ['⚠', 'May fail'], plain: ['▢', 'Group'], user: ['▢', 'Group'] };
  const groupWord = kind => GROUP_WORD[kind] ?? GROUP_WORD.plain;
  const kindWord = n => ({ input: '', portal: '', result: '', error: '', region: n.group === 'choice' ? 'several options · opens' : n.group && n.group !== 'plain' ? `${groupWord(n.group)[0]} ${groupWord(n.group)[1].toLowerCase()} · opens` : 'part of this function', library: n.library ? `${n.library} call` : 'library call',
    component: unknownCall(n) ? 'object call · not known' : 'object call', store: 'stored on the object', folded: 'folded group · double-click to open' }[n.kind] ?? (unknownCall(n) ? 'step · not known' : n.uncertain ? 'step · not certain' : 'step'));
  // Ends of a level drawn as pills, with a caption saying what they are.
  const pillCaption = n => ({ input: 'input', portal: n.portal === 'in' ? (n.from ? clip('from ' + n.from, 28) : 'from one level up') : 'to one level up', result: 'result', error: 'error end' }[n.kind] ?? '');
  // viewing: a proposal under review (nothing selectable); base: a version to compare with (new blocks marked).
  function renderLogic(layer, key, state, { viewing = false, base = null } = {}) {
    const placed = logicPlaced(layer), sel = new Set(viewing ? [] : state.selection), focus = !viewing && state.selection.length === 1 ? state.selection[0] : null;
    // Compared with another version: blocks there are matched by the function they stand for, else by name.
    const baseLogic = base ? getLevel(base, key)?.layers?.logic : null;
    const keyOf = n => n.room ?? n.label;
    const isNew = n => baseLogic && !baseLogic.nodes.some(o => keyOf(o) === keyOf(n));
    const gone = baseLogic ? baseLogic.nodes.filter(o => !['input', 'portal'].includes(o.kind) && !layer.nodes.some(n => keyOf(n) === keyOf(o))) : [];
    // The agent's plan and progress, shown on the Logic blocks they touch (directly, or through the same function).
    const roomOfCalls = id => findItem(state.graph, key, 'node', id)?.engine?.unit;
    const planned = new Map(), status = new Map(), progress = sync.state.meta?.progress ?? {};
    (sync.state.plans?.[sync.state.meta?.currentVersion]?.steps ?? []).forEach((step, i) => (step.implements ?? []).forEach(id => {
      if (layer.nodes.some(n => n.id === id)) planned.set(id, i + 1);
      const room = roomOfCalls(id);
      if (room) for (const n of layer.nodes) if (n.room === room) planned.set(n.id, i + 1);
    }));
    for (const [id, value] of Object.entries(progress)) {
      const room = roomOfCalls(id);
      if (layer.nodes.some(n => n.id === id)) status.set(id, value);
      if (room) for (const n of layer.nodes) if (n.room === room) status.set(n.id, value);
    }
    // Blocks being dragged follow the pointer; arrows touching a moved block are drawn again around it.
    const drag = ui.drag?.kind === 'logic-move' ? ui.drag : null;
    const nodes = placed.nodes.map(n => drag?.ids.has(n.id) ? { ...n, ...logicSize(n), x: n.x + drag.dx, y: n.y + drag.dy } : { ...n, ...logicSize(n) });
    const byId = new Map(nodes.map(n => [n.id, n]));
    const moved = id => drag?.ids.has(id) || byId.get(id)?.moved || byId.get(id)?.rewired;
    const edges = placed.edges.map(e => {
      const a = byId.get(e.from), b = byId.get(e.to);
      if (!a || !b) return { ...e, points: [] };
      // An arrow from a block back to itself moves with it too.
      return moved(e.from) || moved(e.to) || !e.points?.length ? { ...e, points: routeLogic(a, b, e) } : e;
    });
    // Frames hold their blocks: once one of them moves, the frame is measured again, wider for each frame inside it.
    const allGroups = placed.groups.map(g => {
      if (!g.members.some(moved) && g.w) return g;
      const ms = g.members.map(m => byId.get(m)).filter(Boolean);
      if (!ms.length) return g;
      const inner = placed.groups.filter(o => o !== g && o.members.length < g.members.length && o.members.every(m => g.members.includes(m))).length, pad = 22 + 14 * Math.min(inner, 3);
      const x = Math.min(...ms.map(n => n.x)) - pad, y = Math.min(...ms.map(n => n.y)) - pad - 14;
      return { ...g, x, y, w: Math.max(...ms.map(n => n.x + n.w)) + pad - x, h: Math.max(...ms.map(n => n.y + n.h)) + pad - y };
    });
    // A folded group shows as one block where its frame was; a folded group inside another folded one is not shown.
    const folded = allGroups.filter(g => g.folded && !g.removed && g.w).sort((a, b) => b.members.length - a.members.length), foldOf = new Map();
    for (const g of folded) if (!foldOf.has(g.members[0]) || !g.members.every(m => foldOf.has(m))) for (const m of g.members) if (!foldOf.has(m)) foldOf.set(m, g.id);
    const shownFolds = folded.filter(g => g.members.some(m => foldOf.get(m) === g.id));
    const groups = allGroups.filter(g => (g.removed || !g.folded) && !g.members.every(m => foldOf.has(m)));
    if (shownFolds.length) {
      const blocks = shownFolds.map(g => ({ id: g.id, kind: 'folded', group: g.kind, label: g.label, style: g.style, w: 230, h: 64, x: g.x, y: Math.round(g.y + (g.h - 64) / 2), count: g.members.length, blockNotes: g.blockNotes, ins: [], outs: [] }));
      const hidden = id => foldOf.has(id);
      const kept = [], seen = new Set();
      for (const e of edges) {
        const from = foldOf.get(e.from) ?? e.from, to = foldOf.get(e.to) ?? e.to;
        if (from === to && (hidden(e.from) || hidden(e.to))) continue;
        if (!hidden(e.from) && !hidden(e.to)) { kept.push(e); continue; }
        const key = from + '>' + to + ':' + e.label;
        if (seen.has(key)) continue;
        seen.add(key);
        kept.push({ ...e, from, to, points: [] });
      }
      for (let i = nodes.length - 1; i >= 0; i--) if (hidden(nodes[i].id)) nodes.splice(i, 1);
      nodes.push(...blocks);
      for (const n of nodes) byId.set(n.id, n);
      for (const b of blocks) { b.ins = [...new Set(kept.filter(e => e.to === b.id).map(e => e.label))]; b.outs = [...new Set(kept.filter(e => e.from === b.id).map(e => e.label))]; }
      edges.length = 0;
      for (const e of kept) edges.push(e.points?.length ? e : { ...e, points: routeLogic(byId.get(e.from), byId.get(e.to), e) });
    }
    // A step inside a path frame does not repeat the frame's condition on itself.
    const framedBy = new Map();
    for (const g of groups) if (g.kind === 'path' && !g.removed) for (const m of g.members) framedBy.set(m, g.label);
    let out = '';
    for (const g of [...groups].filter(g => g.w).sort((a, b) => b.w * b.h - a.w * a.h)) {
      const [mark] = groupWord(g.kind), label = clip((g.label.startsWith(mark) ? '' : mark + ' ') + g.label, 40), bw = label.length * 6.6 + 40;
      const look = g.style ?? {}, frameStyle = [look.bg ? `fill:${esc(look.bg)};fill-opacity:.35` : '', look.border ? `stroke:${esc(look.border)}` : ''].filter(Boolean).join(';');
      const changed = g.renamedFrom || g.kindFrom || g.descEdited || g.style, gThread = threadOn(g.id);
      out += `<g class="group logic-frame frame-${esc(g.kind)}${g.by === 'user' ? ' by-user' : ''}${g.removed ? ' removed' : ''}${changed ? ' changed' : ''}${sel.has(g.id) ? ' selected' : ''}" data-id="${esc(g.id)}" data-kind="group" data-flow="1" data-logic="1" data-testid="frame-${esc(g.id)}"><title>${esc(g.desc || groupWord(g.kind)[1])}</title><rect x="${g.x}" y="${g.y}" width="${g.w}" height="${g.h}" rx="16"${frameStyle ? ` style="${frameStyle}"` : ''}/><g class="badge"><rect x="${g.x + 14}" y="${g.y - 11}" width="${bw}" height="22" rx="11"/><text x="${g.x + 24}" y="${g.y + 4}">${esc(label)}</text><text class="fold" data-fold="${esc(g.id)}" x="${g.x + 14 + bw - 16}" y="${g.y + 4}"><title>Fold this group</title>−</text></g>${gThread ? `<g class="thread-mark"><title>Review: ${esc(threadStatusWord(gThread.status))}</title><rect x="${g.x + 14 + bw + 6}" y="${g.y - 11}" width="26" height="22" rx="11"/><text x="${g.x + 14 + bw + 19}" y="${g.y + 4}" text-anchor="middle">💬</text></g>` : ''}</g>`;
    }
    // A selected group lights up the arrows of its blocks.
    const focusIds = new Set(focus ? [focus, ...(placed.groups.find(g => g.id === focus)?.members ?? [])] : []);
    // Lines first, then every name on top of all lines, each placed clear of blocks and of the names before it.
    const taken = nodes.map(n => ({ x: n.x - 4, y: n.y - 10, w: n.w + 8, h: n.h + 20 }));
    let pills = '';
    for (const e of edges) {
      if (!e.points?.length) continue;
      const on = focus && (focusIds.has(e.from) || focusIds.has(e.to) || e.id === focus), text = e.label || (e.kind === 'fail' ? e.condition : '');
      const look = e.style ?? {}, d = roundedPath(e.points);
      const lineStyle = [look.color ? `stroke:${esc(look.color)}` : '', look.line ? `stroke-dasharray:${EDGE_DASH[look.line] ?? 'none'}` : '', look.line === 'dotted' ? 'stroke-linecap:round' : ''].filter(Boolean).join(';');
      const cls = `edge logic-edge kind-${esc(e.kind ?? 'data')}${on ? ' hot' : focus ? ' dim' : ''}${sel.has(e.id) ? ' selected' : ''}${e.by === 'user' ? ' by-user' : ''}${e.removed ? ' removed' : ''}`;
      out += `<g class="${cls}" data-id="${esc(e.id)}" data-kind="edge" data-flow="1" data-logic="1" data-testid="logic-edge-${esc(e.id)}"><path class="hit" d="${d}"/><path class="line" d="${d}" marker-end="url(#arrow)"${lineStyle ? ` style="${lineStyle}"` : ''}/></g>`;
      if (text) {
        const at = pillAt(e.points, clip(text, 28), taken);
        pills += `<g class="edge logic-edge kind-${esc(e.kind ?? 'data')}${on ? ' hot' : focus ? ' dim' : ''}${e.by === 'user' ? ' by-user' : ''}${e.removed ? ' removed' : ''}" data-id="${esc(e.id)}" data-kind="edge" data-flow="1" data-logic="1"><g class="pill"><rect x="${at.x - at.width / 2}" y="${at.y - 9}" width="${at.width}" height="18" rx="9"${look.color ? ` style="stroke:${esc(look.color)}"` : ''}/><text x="${at.x}" y="${at.y + 4}" text-anchor="middle"${look.color ? ` style="fill:${esc(look.color)}"` : ''}>${esc(clip(text, 28))}</text></g></g>`;
      }
    }
    out += pills;
    for (const n of nodes) {
      const { w, h } = logicSize(n), pill = ['input', 'portal', 'result', 'error'].includes(n.kind), inner = (n.child && getLevel(state.graph, n.child)) || n.kind === 'folded';
      const style = n.style ?? {}, sub = kindWord(n), caption = pillCaption(n);
      const body = `<rect class="body" width="${w}" height="${h}" rx="${pill ? h / 2 : 12}"${style.bg ? ` style="fill:${esc(style.bg)}"` : ''}/>`;
      const stack = inner && !pill ? `<rect class="stack" x="5" y="5" width="${w}" height="${h}" rx="12"/>` : '';
      const ink = style.fg ? ` style="fill:${esc(style.fg)}"` : '';
      const title = pill ? `<text class="title" x="${w / 2}" y="${caption ? h / 2 - 1 : h / 2 + 4}" text-anchor="middle"${ink}>${esc(clip(n.label, 24))}</text>${caption ? `<text class="sub" x="${w / 2}" y="${h / 2 + 13}" text-anchor="middle">${esc(caption)}</text>` : ''}`
        : `<text class="title" x="16" y="${sub ? 26 : h / 2 + 4}"${ink}>${esc(clip(n.label, 26))}</text>${sub ? `<text class="sub" x="16" y="44"${style.fg ? ` style="fill:${esc(style.fg)};opacity:.75"` : ''}>${esc(sub)}</text>` : ''}`;
      const count = n.kind === 'folded' ? n.count : inner ? (logicOf(state.graph, n.child)?.nodes ?? inner.nodes ?? []).filter(m => !['input', 'portal', 'result', 'error'].includes(m.kind)).length : 0;
      const chip = inner && !pill ? `<g class="chip"><rect x="${w - 86}" y="${h - 9}" width="74" height="18" rx="9"/><text x="${w - 49}" y="${h + 4}" text-anchor="middle">${n.kind === 'folded' ? '▸' : '⤵'} ${count} inside</text></g>` : '';
      const when = n.when && !pill && framedBy.get(n.id) !== n.when ? `<g class="when"><title>${esc(n.when)}</title><rect x="12" y="-9" width="${Math.min(w - 24, clip(n.when, 30).length * 5.8 + 16)}" height="17" rx="8.5"/><text x="20" y="3">${esc(clip(n.when, 30))}</text></g>` : '';
      const ports = (n.ins ?? []).map((_, i, list) => `<circle class="port" cx="0" cy="${h * (i + 1) / (list.length + 1)}" r="4"/>`).join('')
        + (n.outs ?? []).map((_, i, list) => `<circle class="port" cx="${w}" cy="${h * (i + 1) / (list.length + 1)}" r="4"/>`).join('');
      // Marks: your sketch, marked to remove, new since the compared version, plan step, progress, notes on it.
      const tag = n.removed ? 'to remove' : n.by === 'user' ? 'your sketch' : n.renamedFrom ? 'renamed' : '';
      const tagMark = tag && !pill ? `<g class="tag"><rect x="${w - 12 - (tag.length * 5.6 + 14)}" y="-9" width="${tag.length * 5.6 + 14}" height="17" rx="8.5"/><text x="${w - 12 - (tag.length * 5.6 + 14) + 7}" y="3">${tag}</text></g>` : '';
      const step = planned.get(n.id), notes = n.blockNotes?.filter(x => x.status !== 'resolved').length ?? 0, state_ = status.get(n.id), thread = threadOn(n.id);
      const threadMark = thread && !pill ? `<g class="thread-mark"><title>Review: ${esc(threadStatusWord(thread.status))}</title><rect x="${w - 30}" y="${h - 9}" width="26" height="18" rx="9"/><text x="${w - 17}" y="${h + 4}" text-anchor="middle">💬</text></g>` : '';
      const stepMark = step ? `<g class="plan-step" aria-label="Plan step ${step}"><circle cx="${w}" cy="0" r="10"/><text x="${w}" y="4" text-anchor="middle">${step}</text></g>` : '';
      const noteMark = notes ? `<g class="note-count"><title>${notes} notes on this block</title><rect x="${pill ? 8 : w - 46}" y="${h - 9}" width="32" height="18" rx="9"/><text x="${pill ? 24 : w - 30}" y="${h + 4}" text-anchor="middle">✎ ${notes}</text></g>` : '';
      const handle = !viewing && sel.has(n.id) && !n.removed && !['result', 'error'].includes(n.kind) ? `<circle class="handle" data-handle="${esc(n.id)}" cx="${w + 14}" cy="${h / 2}" r="7"><title>Drag to another block to connect</title></circle>` : '';
      const cls = `node logic-node kind-${esc(n.kind ?? 'step')}${sel.has(n.id) ? ' selected' : ''}${n.uncertain ? ' uncertain' : ''}${ui.highlight === n.id ? ' highlight' : ''}${n.by === 'user' ? ' by-user' : ''}${n.removed ? ' removed' : ''}${step ? ' plan-target' : ''}${state_ ? ` status-${esc(state_)}` : ''}${isNew(n) ? ' diff-added' : ''}`;
      out += `<g class="${cls}" data-id="${esc(n.id)}" data-kind="${n.kind === 'folded' ? 'group' : 'node'}"${n.kind === 'folded' ? ' data-folded="1"' : ''} data-flow="1" data-logic="1"${n.room ? ` data-room="${esc(n.room)}"` : ''} tabindex="0" role="button" aria-label="${esc(n.label)}" data-testid="logic-${esc(n.id)}" transform="translate(${n.x},${n.y})">${stack}${body}${title}${ports}${chip}${when}${tagMark}${stepMark}${noteMark}${threadMark}${handle}</g>`;
    }
    // Canvas notes: one added in Logic sits where it was put and moves like a block; others (such as what DeNest
    // could not see) are stacked above the blocks.
    const noteDrag = ui.drag?.kind === 'move' ? ui.drag : null;
    let top = Math.min(40, ...nodes.map(n => n.y), ...groups.filter(g => g.w).map(g => g.y)) - 24;
    const left = Math.min(0, ...nodes.map(n => n.x));
    for (const note of state.graph.notes.filter(item => item.level === key)) {
      const w = noteWidth(note), h = noteHeight(note), lines = wrapText(note.text, Math.max(12, Math.floor((w - 20) / 7))).map((line, i) => `<text x="10" y="${22 + i * 18}">${esc(line)}</text>`).join('');
      const own = note.layer === 'logic', dx = own && noteDrag?.ids.has(note.id) ? noteDrag.dx : 0, dy = own && noteDrag?.ids.has(note.id) ? noteDrag.dy : 0;
      const x = own ? note.x + dx : left, y = own ? note.y + dy : (top -= h + 12) + 12;
      out += `<g class="note${note.status === 'resolved' ? ' resolved' : ''}${sel.has(note.id) ? ' selected' : ''}" data-id="${esc(note.id)}" data-kind="note"${own ? '' : ' data-flow="1"'} transform="translate(${x},${y})"><rect width="${w}" height="${h}" rx="6"/>${lines}</g>`;
    }
    // Compared with another version: what was there and is gone now.
    if (gone.length) out += `<g class="note logic-gone" transform="translate(${left},${Math.max(...nodes.map(n => n.y + n.h), 0) + 40})"><rect width="420" height="${30 + Math.min(gone.length, 8) * 18}" rx="6"/><text x="10" y="20">Gone since that version:</text>${gone.slice(0, 8).map((o, i) => `<text x="10" y="${40 + i * 18}">− ${esc(clip(o.label, 50))}</text>`).join('')}</g>`;
    world.setAttribute('transform', `translate(${state.view.panX},${state.view.panY}) scale(${state.view.zoom})`);
    viewport.innerHTML = out;
  }
  // ---------- review threads: one per change asked for that needs code ----------
  const THREAD_WORDS = { open: 'open', will_do: 'will do', question: 'question', not_possible: 'not possible', bigger_change: 'needs a bigger change', agreed: 'agreed', dropped: 'dropped', done: 'done', not_done: 'not done yet' };
  const threadStatusWord = status => THREAD_WORDS[status] ?? status;
  const threadOn = id => (sync.state.threads ?? []).filter(t => t.itemId === id && (t.level ?? 'root') === st().view.level && !['dropped'].includes(t.status)).at(-1) ?? null;
  const threadDrafts = new Map();
  function threadHtml(t) {
    const who = m => m.by === 'user' ? (m.via === 'chat' ? 'You (in chat)' : 'You') : m.by === 'agent' ? 'Agent' : 'DeNest';
    const closed = ['done', 'dropped'].includes(t.status);
    return `<article class="review-thread" data-thread="${esc(t.id)}"><div><span class="status s-${esc(t.status)}">${esc(threadStatusWord(t.status))}</span><a data-thread-goto="${esc(t.id)}">${esc(t.change)}</a></div>
      ${(t.messages ?? []).map(m => `<p class="msg"><b>${who(m)}:</b> ${esc(m.text)}</p>`).join('')}
      ${sync.state.mode === 'live' ? `<textarea rows="2" data-thread-text="${esc(t.id)}" placeholder="Reply…">${esc(threadDrafts.get(t.id) ?? '')}</textarea>
      <div class="row"><button data-thread-reply="${esc(t.id)}">Reply</button>${closed ? `<button data-thread-status="open" data-thread-id="${esc(t.id)}">Reopen</button>` : `<button data-thread-status="agreed" data-thread-id="${esc(t.id)}">Agree</button><button data-thread-status="dropped" data-thread-id="${esc(t.id)}">Drop</button>`}</div>` : ''}</article>`;
  }
  function renderReview() {
    const threads = sync.state.threads ?? [];
    const list = $('#review-list'), item = $('#item-review');
    if (list && !list.contains(document.activeElement)) list.innerHTML = threads.length ? [...threads].reverse().map(threadHtml).join('') : '<p class="muted">No review threads yet. When you Send a change that needs code, each one gets a thread here.</p>';
    const id = st().selection.length === 1 ? st().selection[0] : null, mine = id ? threads.filter(t => t.itemId === id && (t.level ?? 'root') === st().view.level) : [];
    if (item && !item.contains(document.activeElement)) item.innerHTML = mine.length ? '<h4>Review</h4>' + mine.map(threadHtml).join('') : '';
    const box = $('#start-before-approval');
    if (box) { box.checked = !!sync.state.meta?.startBeforeApproval; box.disabled = sync.state.mode !== 'live'; }
  }
  for (const where of ['#review-list', '#item-review']) {
    $(where).addEventListener('input', e => { const id = e.target.dataset?.threadText; if (id) threadDrafts.set(id, e.target.value); });
    $(where).addEventListener('click', e => {
      const reply = e.target.closest?.('[data-thread-reply]'), status = e.target.closest?.('[data-thread-status]'), go = e.target.closest?.('[data-thread-goto]');
      if (reply) { const id = reply.dataset.threadReply, text = threadDrafts.get(id) ?? ''; if (!text.trim()) return; threadDrafts.delete(id); document.activeElement?.blur(); sync.replyThread(id, { text }); return; }
      if (status) { const id = status.dataset.threadId, text = threadDrafts.get(id) ?? ''; threadDrafts.delete(id); document.activeElement?.blur(); sync.replyThread(id, { text, status: status.dataset.threadStatus }); return; }
      if (go) {
        const t = (sync.state.threads ?? []).find(x => x.id === go.dataset.threadGoto);
        if (!t) return;
        if ((t.level ?? 'root') !== st().view.level && getLevel(st().graph, t.level ?? 'root')) model.enterLevel(t.level ?? 'root');
        if (currentLayer() !== 'logic') switchLayer('logic');
        if (logicNode(t.itemId) || logicGroup(t.itemId) || logicEdge(t.itemId)) { ui.selectionTab = 'details'; model.select([t.itemId]); ui.highlight = t.itemId; setTimeout(() => { if (ui.highlight === t.itemId) { ui.highlight = null; renderCanvas(); } }, 1600); }
        else flash('That item is not on this version of the map');
      }
    });
  }
  $('#start-before-approval').addEventListener('change', e => sync.setStartBeforeApproval(e.target.checked));

  // A dotted end leads to a block on another level: go there and make it pulse.
  function jumpToLogic(link) {
    const graph = st().graph;
    if (!getLevel(graph, link.level)) { flash('That block is no longer on this map'); return; }
    model.enterLevel(link.level);
    fit();
    ui.selectionTab = 'details'; model.select([link.node]); ui.highlight = link.node; renderCanvas();
    setTimeout(() => { if (ui.highlight === link.node) { ui.highlight = null; renderCanvas(); } }, 2600);
  }
  function openLogicNode(id) {
    const n = logicNode(id);
    if (!n) return false;
    if (n.link) { jumpToLogic(n.link); return true; }
    if (n.child && getLevel(st().graph, n.child)) { model.enterLevel(n.child); fit(); return true; }
    if (n.room) { sync.requestSubgraph(id); flash('Mapping the inside of ' + n.label + '…'); return true; }
    // A block you sketched: double-click renames it.
    if (n.by === 'user') { startEdit('node', id); return true; }
    // DeNest could not tell what runs here: say so, with the way to find out at hand.
    if (unknownCall(n)) { ui.selectionTab = 'details'; model.select([id]); workspace?.revealSelection(true); flash('DeNest could not tell what runs here. Ask your agent to find it'); return true; }
    flash(n.kind === 'library' ? 'This runs code of ' + (n.library ?? 'a library') + ', outside your project' : 'This block has no inside');
    return true;
  }
  const unknownCall = n => !!n?.call && !n.room && !n.child && n.kind !== 'library' && (n.kind === 'component' || n.uncertain);
  const askAgent = (id, text = '') => { if (sync.askAbout(id, text)) { ui.wrongOpen = null; ui.detailsKey = null; flash(text ? 'Sent. Your coding agent checks it and DeNest redraws the map' : 'Asked. Your coding agent picks it up with your next message'); render(); } else flash('Wait until the current work is done'); };
  function openFlowNode(id) {
    if (inLogic()) return openLogicNode(id);
    const n = flowNode(id);
    if (!n) return false;
    if (n.phase) { ui.openPhases.add(n.id); model.select([]); render(); return true; }
    if (n.child) { model.enterLevel(n.child); fit(); return true; }
    if (n.expandable && n.room) { sync.requestSubgraph(id); flash('Mapping the inside of ' + n.label + '…'); return true; }
    return true;
  }
  const readOnlyFlow = () => { if (!inFlow()) return false; flash('Flow is drawn by DeNest: switch to Logic or Calls (L) to add or move blocks'); return true; };


  // ---------- canvas ----------
  function edgePoints(a, b) {
    return [a.x + nodeWidth(a), a.y + nodeHeight(a) / 2, b.x, b.y + nodeHeight(b) / 2];
  }
  function groupBox(g, nodes) {
    if(Array.isArray(nodes))nodes=new Map(nodes.map(n=>[n.id,n]));
    const ms = g.members.map((m) => nodes.get(m)).filter(Boolean);
    if (!ms.length) return null;
    const x = Math.min(...ms.map((n) => n.x)) - 16;
    const y = Math.min(...ms.map((n) => n.y)) - 30;
    return { x, y, w: Math.max(...ms.map((n) => n.x + nodeWidth(n))) + 16 - x, h: Math.max(...ms.map((n) => n.y + nodeHeight(n))) + 16 - y };
  }
  // fromY: where the pointer starts, so it ends on the near edge of a block instead of over its label.
  function anchorFor(ptr, lv, nodes, fromY) {
    if (ptr.kind === 'node') { const n = nodes.get(ptr.target); return n && [n.x + nodeWidth(n) / 2, fromY > n.y + nodeHeight(n) / 2 ? n.y + nodeHeight(n) : n.y]; }
    if (ptr.kind === 'edge') {
      const e = lv.edges.find((x) => x.id === ptr.target);
      const a = e && nodes.get(e.from);
      const b = e && nodes.get(e.to);
      if (!a || !b) return null;
      const [x1, y1, x2, y2] = edgePoints(a, b);
      return [(x1 + x2) / 2, (y1 + y2) / 2];
    }
    const g = lv.groups.find((x) => x.id === ptr.target);
    const box = g && groupBox(g, nodes);
    return box && [box.x + box.w / 2, box.y];
  }

  function renderCanvas() {
    requestAnimationFrame(() => workspace?.refresh());
    const current=st(),proposal=activeProposal();
    const viewing=proposal&&ui.previewJob===proposal.jobId;
    if(viewing&&ui.previewCache?.jobId!==proposal.jobId)ui.previewCache={jobId:proposal.jobId,graph:normalizeGraph(proposal.graph)};
    const state=viewing?{...current,graph:ui.previewCache.graph}:current;
    const key = getLevel(state.graph,state.view.level)?state.view.level:ROOT;
    const lv = getLevel(state.graph,key);
    renderLayerSwitch();
    if (currentLayer() === 'logic' && lv.layers?.logic) {
      // A proposal under review and a compared version are drawn in Logic too.
      svg.toggleAttribute('inert', Boolean(viewing));
      renderLogic(lv.layers.logic, key, state, { viewing, base: viewing ? sync.state.versions[proposal.baseVersion] : ui.compareWith ? sync.state.versions[ui.compareWith] : null });
      return;
    }
    if (!viewing && !ui.compareWith && currentLayer() === 'flow' && lv.layers?.flow) { renderFlow(lv.layers.flow, key, state); return; }
    const sel = new Set(viewing?[]:state.selection);
    svg.toggleAttribute('inert',Boolean(viewing));
    const gripRadius=root.classList.contains('touch-input')?Math.max(7,14/state.view.zoom):7;
    const gripSize=root.classList.contains('touch-input')?Math.max(10,22/state.view.zoom):10;
    const d = !viewing&&ui.drag?.kind === 'move' ? ui.drag : null;
    const at = (item) => (d && d.ids.has(item.id) ? { x: item.x + d.dx, y: item.y + d.dy } : { x: item.x, y: item.y });
    const nodes = new Map(lv.nodes.map((n) => [n.id, { ...n, ...at(n) }]));
    const base = viewing ? sync.state.versions[proposal.baseVersion] : ui.compareWith ? sync.state.versions[ui.compareWith] : null;
    const diff = base ? diffGraphs(base, state.graph) : null;
    const mark = (id) => (!diff ? '' : diff.added.some((x) => x.id === id) ? ' diff-added' : diff.changed.some((x) => x.id === id) ? ' diff-changed' : '');
    const on = (id) => (sel.has(id) ? ' selected' : '');
    // Blocks a plan changes are outlined and numbered, so the plan reads on the map instead of as text.
    const planSteps = sync.state.plans?.[sync.state.meta?.currentVersion]?.steps ?? [];
    const planned = new Map(planSteps.flatMap((step, i) => (step.implements ?? []).map((id) => [id, i + 1])));
    const progress = sync.state.meta?.progress ?? {};
    let out = '';
    let topLayer = ''; // selected edge ends: drawn last so blocks don't cover them

    for (const g of lv.groups) {
      const b = groupBox(g, nodes);
      if (!b) continue;
      out += `<g class="group${on(g.id)}${mark(g.id)}" data-id="${esc(g.id)}" data-kind="group" data-testid="group-${esc(g.id)}"><rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="12"/><text x="${b.x + 10}" y="${b.y + 18}">${esc(clip(g.label, 30))}</text></g>`;
    }
    for (const e of lv.edges) {
      const a = nodes.get(e.from);
      const b = nodes.get(e.to);
      if (!a || !b) continue;
      const [x1, y1, x2, y2] = edgePoints(a, b);
      const mx = (x1 + x2) / 2;
      const path = `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`;
      if (sel.has(e.id)) {
        topLayer += `<g data-testid="edge-${esc(e.id)}-ends"><circle class="edge-end" data-end="from" data-edge="${esc(e.id)}" cx="${x1}" cy="${y1}" r="${gripRadius}"/><circle class="edge-end" data-end="to" data-edge="${esc(e.id)}" cx="${x2}" cy="${y2}" r="${gripRadius}"/></g>`;
      }
      out += `<g class="edge${on(e.id)}${mark(e.id)}${a.link || b.link ? ' cross' : ''}" data-id="${esc(e.id)}" data-kind="edge" data-testid="edge-${esc(e.id)}"><path class="hit" d="${path}"/><path class="line" d="${path}" marker-end="url(#arrow)"/>${e.label ? `<text x="${mx}" y="${(y1 + y2) / 2 - 8}" text-anchor="middle">${esc(clip(e.label, 24))}</text>` : ''}</g>`;
    }
    // Selected blocks stay above neighboring blocks, including their resize handles.
    for (const n of [...nodes.values()].sort((a,b)=>Number(sel.has(a.id))-Number(sel.has(b.id)))) {
      const status = progress[n.id] ?? n.status;
      const noteCount = (n.blockNotes ?? []).length;
      out += `<g class="node kind-${esc(n.kind)}${on(n.id)}${mark(n.id)}${planned.has(n.id) ? ' plan-target' : ''}${n.link ? ' linked' : ''}${n.by === 'agent' ? ' by-agent' : ''}${ui.highlight === n.id ? ' highlight' : ''}${status ? ` status-${esc(status)}` : ''}" data-id="${esc(n.id)}" data-kind="node" tabindex="0" role="button" aria-label="${esc(n.label)}" data-testid="node-${esc(n.id)}" transform="translate(${n.x},${n.y})"><rect class="body" width="${nodeWidth(n)}" height="${nodeHeight(n)}" rx="10"${n.color ? ` style="fill:${esc(n.color)}"` : ''}/><text class="label" x="${nodeWidth(n) / 2}" y="${nodeHeight(n) / 2 + 5}" text-anchor="middle">${esc(clip(n.label, 22))}</text>${n.link ? `<g transform="translate(${nodeWidth(n) - 20},4) scale(.6)"><title>Shown elsewhere: double-click to go there</title><path class="link-badge" d="${ICON_PATHS.jump}"/></g>` : n.child ? `<text class="badge" x="${nodeWidth(n) - 16}" y="16">⧉</text>` : ''}${planned.has(n.id) ? `<g class="plan-step" aria-label="Plan step ${planned.get(n.id)}"><circle cx="${nodeWidth(n)}" cy="0" r="10"/><text x="${nodeWidth(n)}" y="4" text-anchor="middle">${planned.get(n.id)}</text></g>` : ''}${n.by === 'agent' ? `<g class="agent-mark" data-testid="agent-mark-${esc(n.id)}"><title>Added by the coding agent, not mapped by DeNest</title><rect x="6" y="5" width="36" height="13" rx="6.5"/><text x="24" y="14.5" text-anchor="middle">agent</text></g>` : ''}${noteCount ? `<g class="note-count" data-testid="block-note-count-${esc(n.id)}" aria-label="${noteCount} notes"><title>${noteCount} attached notes</title><rect x="8" y="-9" width="32" height="18" rx="9"/><text x="24" y="4" text-anchor="middle">${noteCount}</text></g>` : ''}${sel.has(n.id) ? `<rect class="resize-handle" data-resize="${esc(n.id)}" x="${root.classList.contains('touch-input')?-gripSize/2:nodeWidth(n)-gripSize/2}" y="${nodeHeight(n)-gripSize/2}" width="${gripSize}" height="${gripSize}"/>` : ''}<circle class="handle" data-handle="${esc(n.id)}" cx="${nodeWidth(n)}" cy="${nodeHeight(n) / 2}" r="${gripRadius}"/></g>`;
    }
    if (diff) {
      const baseLevel = getLevel(base, key);
      for(const r of diff.removed.filter(x=>x.kind==='edge'&&x.level===key)) {
        const edge=baseLevel?.edges.find(edge=>edge.id===r.id);
        const from=baseLevel?.nodes.find(node=>node.id===edge?.from),to=baseLevel?.nodes.find(node=>node.id===edge?.to);
        if(from&&to) {
          const [x1,y1,x2,y2]=edgePoints(from,to),mx=(x1+x2)/2;
          out+=`<g class="diff-removed"><path d="M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}"/></g>`;
        }
      }
      for (const r of diff.removed.filter((x) => x.kind === 'node' && x.level === key)) {
        const n = baseLevel?.nodes.find((x) => x.id === r.id);
        if (n) out += `<g class="diff-removed" data-testid="ghost-${esc(n.id)}" transform="translate(${n.x},${n.y})"><rect width="${nodeWidth(n)}" height="${nodeHeight(n)}" rx="10"/><text x="10" y="${nodeHeight(n) / 2 + 5}">${esc(clip(n.label, 22))}</text></g>`;
      }
    }
    const dangling = new Set(danglingPointers(state.graph).map((x) => `${x.noteId}:${x.index}`));
    let pointers = '';
    let notes = '';
    for (const p of state.graph.notes.filter((x) => x.level === key)) {
      const pos = at(p);
      const h = noteHeight(p);
      const sx = pos.x + noteWidth(p) / 2;
      const sy = pos.y;
      p.pointers.forEach((ptr, i) => {
        if (ptr.level !== key) return;
        const isDangling = dangling.has(`${p.id}:${i}`);
        const target = isDangling ? [sx + 30, sy - 40] : anchorFor(ptr, lv, nodes, sy);
        if (!target) return;
        const xy = `x1="${sx}" y1="${sy}" x2="${target[0]}" y2="${target[1]}"`;
        pointers += `<g class="pointer${isDangling ? ' dangling' : ''}" data-note="${esc(p.id)}" data-index="${i}" data-testid="pointer-${esc(p.id)}-${i}"><line class="hit" ${xy}/><line class="vis" ${xy} marker-end="url(#dot)"/></g>`;
      });
      const lines = wrapText(p.text, Math.max(12,Math.floor((noteWidth(p)-20)/7))).map((l, i) => `<text x="10" y="${22 + i * 18}">${esc(l)}</text>`).join('');
      notes += `<g class="note${on(p.id)}${mark(p.id)}${p.status === 'resolved' ? ' resolved' : ''}" data-id="${esc(p.id)}" data-kind="note" tabindex="0" role="button" aria-label="${esc(clip(p.text,60))}" data-testid="note-${esc(p.id)}" transform="translate(${pos.x},${pos.y})"><rect width="${noteWidth(p)}" height="${h}" rx="6"/>${lines}${sel.has(p.id) ? `<rect class="resize-handle" data-resize="${esc(p.id)}" x="${-gripSize/2}" y="${h-gripSize/2}" width="${gripSize}" height="${gripSize}"/>` : ''}<circle class="pointer-handle" data-pointer-from="${esc(p.id)}" cx="${noteWidth(p)}" cy="${h}" r="${gripRadius}"/></g>`;
    }
    world.setAttribute('transform', `translate(${state.view.panX},${state.view.panY}) scale(${state.view.zoom})`);
    viewport.innerHTML = out + pointers + notes + topLayer;
  }

  function drawOverlay() {
    const d = ui.drag;
    if (!d || !d.cur) { overlay.innerHTML = ''; return; }
    if (d.kind === 'box') {
      const x = Math.min(d.start.x, d.cur.x);
      const y = Math.min(d.start.y, d.cur.y);
      overlay.innerHTML = `<rect x="${x}" y="${y}" width="${Math.abs(d.cur.x - d.start.x)}" height="${Math.abs(d.cur.y - d.start.y)}"/>`;
    } else {
      overlay.innerHTML = `<line x1="${d.start.x}" y1="${d.start.y}" x2="${d.cur.x}" y2="${d.cur.y}"/>`;
    }
  }

  // ---------- inline editing ----------
  function startEdit(kind, id) {
    const el = viewport.querySelector(`[data-id="${CSS.escape(id)}"]`);
    if (!el) return;
    const state = st();
    // In Logic: a block's name (any block; renaming one of DeNest's is listed for the agent), the data name of an
    // arrow you drew, the name of a group you made.
    const logicItem = kind === 'node' ? logicNode(id) : kind === 'edge' ? logicEdge(id) : kind === 'group' && inLogic() ? logicOf(state.graph, state.view.level).groups.find(g => g.id === id) : null;
    if (logicItem && kind === 'edge' && logicItem.by !== 'user') return;
    const current = kind === 'note' ? state.graph.notes.find((n) => n.id === id)?.text ?? '' : logicItem ? logicItem.label ?? '' : findItem(state.graph, state.view.level, kind, id)?.label ?? '';
    const r = el.getBoundingClientRect();
    const sr = $('#stage').getBoundingClientRect();
    editor.hidden = false;
    editor.innerHTML = kind === 'note' ? '<textarea data-testid="edit-input"></textarea>' : '<input data-testid="edit-input">';
    Object.assign(editor.style, { left: `${r.left - sr.left}px`, top: `${r.top - sr.top}px`, width: `${Math.max(r.width, 180)}px` });
    const input = editor.firstChild;
    input.value = current;
    input.focus();
    input.select();
    let finished = false;
    const done = (save) => {
      if (finished) return;
      finished = true;
      if (save && input.value !== current && logicItem) {
        act({ type: { node: 'updateLayerNode', edge: 'updateLayerEdge', group: 'updateLayerGroup' }[kind], layer: 'logic', id, patch: { label: input.value } });
      } else if (save && input.value !== current) {
        const type = { node: 'updateNode', note: 'updateNote', edge: 'updateEdge', group: 'updateGroup' }[kind];
        act({ type, id, patch: { [kind === 'note' ? 'text' : 'label']: input.value } });
      }
      editor.hidden = true;
      editor.innerHTML = '';
      svg.focus();
    };
    input.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Escape') done(false);
      if (ev.key === 'Enter' && (kind !== 'note' || ev.metaKey || ev.ctrlKey)) { ev.preventDefault(); done(true); }
    });
    input.addEventListener('blur', () => done(true));
  }

  // ---------- pointer interactions ----------
  // Middle button pans from anywhere; stop the browser's auto-scroll.
  svg.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
  document.addEventListener('pointerdown',e=>{if(!svg.contains(e.target))ui.lastClick=null;});
  svg.addEventListener('pointerdown', (e) => {
    if (e.button === 1 && editor.hidden) {
      e.preventDefault();
      svg.setPointerCapture(e.pointerId);
      ui.downAt = null;
      const v = st().view;
      ui.drag = { kind: 'pan', sx: e.clientX, sy: e.clientY, panX: v.panX, panY: v.panY };
      return;
    }
    if (e.button !== 0) return;
    // A name being typed is saved, and the press still does what it was aimed at.
    if (!editor.hidden) { editor.firstChild?.blur(); if (!editor.hidden) return; }
    root.classList.add('canvas-interacting');
    // Our own double-click detection: every click re-renders the canvas, which stops the browser's dblclick.
    const now = performance.now();
    const last = ui.lastClick;
    ui.downAt = { x: e.clientX, y: e.clientY };
    if (!e.ctrlKey && !e.metaKey && !e.shiftKey && last && now - last.t < 400 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 6) {
      ui.lastClick = null;
      ui.drag = null;
      onDouble(e);
      return;
    }
    const t = e.target.isConnected ? e.target : document.elementFromPoint(e.clientX, e.clientY) ?? e.target;
    const p = toWorld(e);
    svg.setPointerCapture(e.pointerId);
    if(t.dataset?.resize){const id=t.dataset.resize;const item=level().nodes.find(n=>n.id===id)||st().graph.notes.find(n=>n.id===id);const note=st().graph.notes.includes(item);ui.drag={kind:'resize',id,start:p,x:item.x,y:item.y,width:note?noteWidth(item):nodeWidth(item),height:note?noteHeight(item):nodeHeight(item),minWidth:note?120:100};return;}
    if (t.dataset?.phaseClose) { ui.openPhases.delete(t.dataset.phaseClose); ui.drag = null; render(); return; }
    if (t.dataset?.fold) { ui.drag = null; act({ type: 'updateLayerGroup', layer: 'logic', id: t.dataset.fold, patch: { folded: true } }); return; }
    if (t.dataset?.handle) { ui.drag = { kind: 'connect', from: t.dataset.handle, start: p }; return; }
    if (t.dataset?.pointerFrom) { ui.drag = { kind: 'point', note: t.dataset.pointerFrom, start: p }; return; }
    if (t.classList?.contains('edge-end')) { ui.drag = { kind: 'reroute', edge: t.dataset.edge, end: t.dataset.end, start: p }; return; }
    const item = t.closest?.('#viewport [data-kind]');
    if (item) {
      const id = item.dataset.id;
      let selection = st().selection;
      if (e.shiftKey || e.ctrlKey || e.metaKey) selection = selection.includes(id) ? selection.filter((x) => x !== id) : [...selection, id];
      else if (!selection.includes(id)) selection = [id];
      if (selection.length === 1) ui.selectionTab = 'details';
      model.select(selection);
      workspace?.revealSelection();
      // Logic blocks move (the map stays DeNest's; where a block sits is the person's). Arrows are selected only.
      if (item.dataset.logic && item.dataset.kind === 'group' && inLogic()) {
        const ids = new Set([...selection.flatMap(x => logicGroup(x)?.members ?? []), ...selection.filter(x => logicNode(x))].filter(x => logicNode(x)));
        ui.drag = { kind: 'logic-move', ids, start: p, dx: 0, dy: 0 };
        return;
      }
      if (item.dataset.logic && item.dataset.kind === 'node' && inLogic()) {
        ui.drag = { kind: 'logic-move', ids: new Set(selection.filter(x => logicNode(x))), start: p, dx: 0, dy: 0 };
        return;
      }
      // Flow boxes are selected, not dragged: dragging pans the canvas.
      if (item.dataset.flow) { const v = st().view; ui.drag = { kind: 'pan', onItem: true, sx: e.clientX, sy: e.clientY, panX: v.panX, panY: v.panY }; return; }
      if (['node', 'note', 'group'].includes(item.dataset.kind)) {
        // A selected group drags all its member blocks with it.
        const members = level().groups.filter((g) => selection.includes(g.id)).flatMap((g) => g.members);
        const movable = [...selection, ...members].filter((x) => st().graph.notes.some((n) => n.id === x) || level().nodes.some((n) => n.id === x));
        ui.drag = { kind: 'move', ids: new Set(movable), start: p, dx: 0, dy: 0 };
      }
      return;
    }
    if (e.shiftKey || e.ctrlKey || e.metaKey) { ui.drag = { kind: 'box', start: p, previous:[...st().selection] }; return; }
    const v = st().view;
    ui.drag = { kind: 'pan', sx: e.clientX, sy: e.clientY, panX: v.panX, panY: v.panY };
  });

  svg.addEventListener('pointermove', (e) => {
    const d = ui.drag;
    if (!d) return;
    if (d.kind === 'pan') { model.setViewport({ panX: d.panX + e.clientX - d.sx, panY: d.panY + e.clientY - d.sy }); return; }
    const p = toWorld(e);
    if (d.kind === 'move' || d.kind === 'logic-move') { d.dx = p.x - d.start.x; d.dy = p.y - d.start.y; renderCanvas(); return; }
    d.cur = p;
    if(d.kind==='resize'){d.w=Math.max(d.minWidth,Math.min(2000,d.width+p.x-d.start.x));d.h=Math.max(48,Math.min(2000,d.height+p.y-d.start.y));overlay.innerHTML=`<rect x="${d.x}" y="${d.y}" width="${d.w}" height="${d.h}"/>`;return;}
    drawOverlay();
  });

  svg.addEventListener('pointerup', (e) => {
    const d = ui.drag;
    ui.drag = null;
    root.classList.remove('canvas-interacting');
    // Only a press-and-release without movement counts toward a double-click.
    const still = ui.downAt && Math.hypot(e.clientX - ui.downAt.x, e.clientY - ui.downAt.y) < 4;
    ui.lastClick = still && !e.ctrlKey && !e.metaKey && !e.shiftKey ? { t: performance.now(), x: e.clientX, y: e.clientY } : null;
    overlay.innerHTML = '';
    if (!d) return;
    const target = hitAt(e);
    const kind = target?.dataset.kind;
    if(d.kind==='pan'&&!d.onItem&&still&&e.button===0)model.select([]);
    if (d.kind === 'logic-move') {
      // Measured again on release: a quick drag may never send a move in between.
      const end = toWorld(e); d.dx = end.x - d.start.x; d.dy = end.y - d.start.y;
      if (Math.abs(d.dx) + Math.abs(d.dy) > 1 && d.ids.size) act({ type: 'moveLayerNodes', layer: 'logic', ids: [...d.ids], dx: round(d.dx), dy: round(d.dy) });
      else renderCanvas();
    } else if (d.kind === 'move') {
      if (Math.abs(d.dx) + Math.abs(d.dy) > 1) act({ type: 'moveItems', ids: [...d.ids], dx: round(d.dx), dy: round(d.dy) });
      else renderCanvas();
    } else if(d.kind==='resize'){if(d.w)act({type:'resizeItem',id:d.id,width:round(d.w),height:round(d.h)});
    } else if (d.kind === 'connect') {
      if (kind === 'node' && inLogic() && logicNode(d.from) && logicNode(target.dataset.id)) {
        const r = act({ type: 'addLayerEdge', layer: 'logic', from: d.from, to: target.dataset.id });
        if (r?.id) requestAnimationFrame(() => startEdit('edge', r.id));
      } else if (kind === 'node') act({ type: 'addEdge', from: d.from, to: target.dataset.id });
    } else if (d.kind === 'point') {
      if (['node', 'edge', 'group'].includes(kind)) act({ type: 'addPointer', noteId: d.note, kind, target: target.dataset.id });
    } else if (d.kind === 'reroute') {
      if (kind === 'node') act({ type: 'rerouteEdge', id: d.edge, end: d.end, target: target.dataset.id });
      else if (!target) act({ type: 'deleteItems', ids: [d.edge] });
    } else if (d.kind === 'box' && d.cur) {
      const [x1, x2] = [Math.min(d.start.x, d.cur.x), Math.max(d.start.x, d.cur.x)];
      const [y1, y2] = [Math.min(d.start.y, d.cur.y), Math.max(d.start.y, d.cur.y)];
      const inside = (x, y, w, h) => x < x2 && x + w > x1 && y < y2 && y + h > y1;
      const key = st().view.level;
      model.select([...new Set([
        ...(d.previous ?? []),
        ...level().groups.filter(g => { const b = groupBox(g, level().nodes); return b && b.x >= x1 && b.y >= y1 && b.x+b.w <= x2 && b.y+b.h <= y2; }).map(g=>g.id),
        ...(inLogic() ? logicPlaced(logicOf(st().graph, key)).nodes.filter((n) => { const s = logicSize(n); return inside(n.x, n.y, s.w, s.h); })
          : level().nodes.filter((n) => inside(n.x, n.y, nodeWidth(n), nodeHeight(n)))).map((n) => n.id),
        ...st().graph.notes.filter((n) => n.level === key && (!inLogic() || n.layer === 'logic') && inside(n.x, n.y, noteWidth(n), noteHeight(n))).map((n) => n.id),
      ])]);
    }
  });

  svg.addEventListener('pointercancel',()=>{root.classList.remove('canvas-interacting');ui.drag=null;ui.lastClick=null;overlay.innerHTML='';renderCanvas();});

  // Touch navigation is isolated from the desktop pointer state machine. Only
  // deliberate single-finger interactions are replayed through the same edits.
  const replayTouch=(type,point,target=svg,extra={})=>target.dispatchEvent(new PointerEvent(type,{
    bubbles:true,pointerId:point.id??point.pointerId,pointerType:'pen',button:0,
    buttons:type==='pointerup'?0:1,clientX:point.x??point.clientX,clientY:point.y??point.clientY,...extra
  }));
  // If an agent redraw replaces the touched element, cancel rather than editing
  // a different object that has appeared beneath the original finger position.
  const touchTarget=point=>point.target?.isConnected?point.target:null;
  const touchSelectionDone=document.createElement('button');touchSelectionDone.className='touch-selection-done';touchSelectionDone.textContent='Done selecting';touchSelectionDone.hidden=true;root.append(touchSelectionDone);
  touchSelectionDone.onclick=()=>{ui.touchMulti=false;touchSelectionDone.hidden=true;};
  const touchGestures=mountTouchGestures(svg,model,{
    activate(){root.classList.add('touch-input','canvas-interacting');},
    deactivate(){root.classList.remove('canvas-interacting');},
    cancel(){svg.dispatchEvent(new PointerEvent('pointercancel',{bubbles:true,pointerType:'pen'}));},
    navigate(){workspace?.closeTransientPanels();ui.lastClick=null;},
    begin(point){
      const target=touchTarget(point);
      if(!target?.closest?.('#viewport [data-kind]')&&!target?.matches?.('.edge-end'))return false;
      ui.lastClick=null;replayTouch('pointerdown',point,target);return true;
    },
    move(e){replayTouch('pointermove',e);},
    end(e){replayTouch('pointerup',e);ui.lastClick=null;},
    tap(point,e){ui.lastClick=null;const target=touchTarget(point);if(!target)return;replayTouch('pointerdown',point,target,{shiftKey:!!ui.touchMulti});replayTouch('pointerup',e,svg,{shiftKey:!!ui.touchMulti});ui.lastClick=null;},
    hold(point){
      root.classList.remove('canvas-interacting');
      const target=touchTarget(point);if(!target)return;
      const item=target.closest?.('#viewport [data-kind]');
      const id=item?.dataset.id,kind=item?.dataset.kind;
      if(inLogic()){ui.lastClick=null;showLogicMenu(point,id,kind,true);return;}
      const actions=[];
      if(id){
        if(!st().selection.includes(id))model.select([id]);
        actions.push(['Details',()=>{ui.selectionTab='details';renderPanel();workspace.revealSelection(true);}]);
        if(kind==='node')actions.push(['Block notes',()=>{ui.selectionTab='blocknotes';renderPanel();workspace.revealSelection(true);}],['Inner pipeline',()=>{ui.selectionTab='sub';renderPanel();workspace.revealSelection(true);}]);
        actions.push(['Select multiple',()=>{ui.touchMulti=true;touchSelectionDone.hidden=false;}]);
        if(kind==='node')actions.push(['Duplicate',()=>act({type:'duplicateNodes',ids:st().selection})]);
        if(st().selection.filter(x=>level().nodes.some(n=>n.id===x)).length>1)actions.push(['Group selection',()=>$('#group').click()]);
        actions.push(['Delete selection',()=>act({type:'deleteItems',ids:st().selection})]);
      }else{
        const p=toWorld({clientX:point.x,clientY:point.y});
        actions.push(['Add block',()=>act({type:'addNode',x:round(p.x-NODE_W/2),y:round(p.y-NODE_H/2)})],
          ['Add note',()=>{const r=act({type:'addNote',x:round(p.x-NOTE_W/2),y:round(p.y),text:'New note'});if(r?.id)startEdit('note',r.id);}]);
        if(st().selection.length)actions.push(['Clear selection',()=>model.select([])]);
        actions.push(['Fit pipeline',fit]);
      }
      ui.lastClick=null;workspace.showContext(point,id?'Selection actions':'Canvas actions',actions);
    }
  });
  // The Logic menu (right-click, or press and hold on touch): what can be done to a block, an arrow, or the canvas.
  function showLogicMenu(point, id, kind, touch = false) {
    const panel = tab => () => { ui.selectionTab = tab; renderPanel(); workspace?.revealSelection(true); };
    const actions = [];
    if (id) {
      if (!st().selection.includes(id)) model.select([id]);
      const n = kind === 'node' && logicNode(id), e = kind === 'edge' && logicEdge(id), note = kind === 'note';
      actions.push(['Details', panel('details')]);
      if (n) {
        actions.push(['Notes', panel('blocknotes')], ['Inside', panel('sub')]);
        if (!['input', 'portal'].includes(n.kind)) actions.push(['Rename', () => startEdit('node', id)]);
        if (n.child || n.link) actions.push([n.link ? 'Go there' : 'Open inside', () => openLogicNode(id)]);
        else if (n.room) actions.push(['Map inside', () => { sync.requestSubgraph(id); flash('Mapping the inside of ' + n.label + '…'); }]);
        if (unknownCall(n)) actions.push(['Ask what runs here', () => askAgent(id)]);
        if (n.call) actions.push(['Map is wrong here', () => { ui.wrongOpen = id; ui.detailsKey = null; panel('details')(); }]);
      }
      if (e?.by === 'user') actions.push(['Name the data', () => startEdit('edge', id)]);
      const chosen = st().selection.filter(x => logicNode(x));
      if (chosen.length > 1) actions.push(['Group selection', () => act({ type: 'addLayerGroup', layer: 'logic', members: chosen })]);
      if (touch) actions.push(['Select multiple', () => { ui.touchMulti = true; touchSelectionDone.hidden = false; }]);
      const item = n || e;
      if (item?.removed) actions.push(['Keep it', () => act({ type: 'restoreLayerItems', layer: 'logic', ids: [id] })]);
      else if (item) actions.push([item.by === 'user' ? 'Delete' : 'Mark to remove', () => act({ type: 'deleteLayerItems', layer: 'logic', ids: st().selection.filter(x => logicNode(x) || logicEdge(x)) })]);
      if (note) actions.push(['Edit note', () => startEdit('note', id)], ['Delete note', () => act({ type: 'deleteItems', ids: [id] })]);
    } else {
      const p = toWorld({ clientX: point.x, clientY: point.y });
      actions.push(['Add step', () => addLogicBlock(p.x, p.y)],
        ['Add note', () => { const r = act({ type: 'addNote', layer: 'logic', x: round(p.x - NOTE_W / 2), y: round(p.y), text: 'New note' }); if (r?.id) requestAnimationFrame(() => startEdit('note', r.id)); }]);
      if (st().selection.length) actions.push(['Clear selection', () => model.select([])]);
      actions.push(['Fit', fit]);
    }
    workspace?.showContext(point, id ? 'Selection actions' : 'Canvas actions', actions);
  }

  function onDouble(e) {
    const t = document.elementFromPoint(e.clientX, e.clientY) ?? e.target;
    const item = t.closest?.('#viewport [data-kind]');
    if (item?.dataset.logic && item.dataset.kind === 'edge') { startEdit('edge', item.dataset.id); return; }
    if (item?.dataset.logic && item.dataset.kind === 'group' && item.dataset.folded) { act({ type: 'updateLayerGroup', layer: 'logic', id: item.dataset.id, patch: { folded: false } }); return; }
    if (item?.dataset.logic && item.dataset.kind === 'group') { startEdit('group', item.dataset.id); return; }
    if (item?.dataset.flow) { openFlowNode(item.dataset.id); return; }
    if (!item && readOnlyFlow()) return;
    if (!item) {
      const p = toWorld(e);
      if (inLogic()) { addLogicBlock(p.x, p.y); return; }
      act({ type: 'addNode', x: round(p.x - NODE_W / 2), y: round(p.y - NODE_H / 2) });
      return;
    }
    const { id, kind } = item.dataset;
    const linked = kind === 'node' && findItem(st().graph, st().view.level, 'node', id);
    if (linked?.link) { jumpTo(linked.link); return; }
    if (kind === 'node' && !t.classList.contains('label')) {
      const n = findItem(st().graph, st().view.level, 'node', id);
      if (n?.child) { model.enterLevel(n.child); fit(); } else { ui.selectionTab = 'sub'; model.select([id]); }
      return;
    }
    // After the mousedown's own focus change, or the new input would blur at once.
    setTimeout(() => startEdit(kind, id), 0);
  }

  // Go to a block wherever it is: another level of this pipeline or another pipeline. It is centred, selected and
  // briefly highlighted so the eye finds it.
  function jumpTo(link) {
    if (!link?.node) return;
    if (link.pipeline && link.pipeline !== sync.state.project?.activeId) {
      ui.pendingJump = { ...link };
      sync.switchPipeline(link.pipeline);
      return;
    }
    const graph = st().graph;
    const holds = key => getLevel(graph, key)?.nodes.some(n => n.id === link.node);
    const key = link.level && holds(link.level) ? link.level : levelKeys(graph).find(holds);
    if (!key) { flash('The linked block is no longer in this pipeline'); return; }
    model.enterLevel(key);
    const n = getLevel(graph, key).nodes.find(x => x.id === link.node), zoom = Math.max(st().view.zoom, 0.8);
    // In Flow, land on the same function's Flow box when it has one; otherwise show it in Calls.
    if (currentLayer() === 'flow' && flowOf(graph, key)) {
      const flowId = n?.engine?.unit ? roomBox(n.engine.unit) : flowOf(graph, key).nodes.some(x => x.id === link.node) ? link.node : null;
      const target = flowId && flowView(flowOf(graph, key)).byId.get(flowId);
      if (target) {
        model.setViewport({ zoom, panX: svg.clientWidth / 2 - (target.x + nodeWidth(target) / 2) * zoom, panY: svg.clientHeight / 2 - (target.y + nodeHeight(target) / 2) * zoom });
        ui.selectionTab = 'details'; model.select([flowId]); ui.highlight = flowId; renderCanvas();
        setTimeout(() => { if (ui.highlight === flowId) { ui.highlight = null; renderCanvas(); } }, 2600);
        return;
      }
      ui.layer = 'calls';
    }
    if (!n) { flash('That block is not on this level'); return; }
    model.setViewport({ zoom, panX: svg.clientWidth / 2 - (n.x + nodeWidth(n) / 2) * zoom, panY: svg.clientHeight / 2 - (n.y + nodeHeight(n) / 2) * zoom });
    ui.selectionTab = 'details';
    model.select([link.node]);
    ui.highlight = link.node;
    renderCanvas();
    setTimeout(() => { if (ui.highlight === link.node) { ui.highlight = null; renderCanvas(); } }, 2600);
  }

  svg.addEventListener('keydown',e=>{if((e.key==='Enter'||e.key===' ')&&e.target.dataset.id){e.preventDefault();ui.selectionTab='details';model.select([e.target.dataset.id]);}});
  svg.addEventListener('contextmenu', (e) => {
    const t = e.target.closest?.('.pointer');
    // In Logic, right-click opens the menu for what is under the pointer (or the canvas).
    if (!t && inLogic()) {
      e.preventDefault();
      const item = e.target.closest?.('#viewport [data-kind]');
      const r = $('#stage').getBoundingClientRect();
      showLogicMenu({ x: e.clientX, y: e.clientY, clientX: e.clientX, clientY: e.clientY, stageX: e.clientX - r.left, stageY: e.clientY - r.top }, item?.dataset.id, item?.dataset.kind);
      return;
    }
    if (!t) return;
    e.preventDefault();
    act({ type: 'removePointer', noteId: t.dataset.note, index: Number(t.dataset.index) });
  });

  svg.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = svg.getBoundingClientRect();
    model.zoomAt(e.clientX - r.left, e.clientY - r.top, e.deltaY < 0 ? 1.1 : 1 / 1.1);
  }, { passive: false });

  document.addEventListener('keydown', (e) => {
    if(e.key==='Escape')ui.lastClick=null;
    if (e.target.closest?.('input, textarea, select')) return;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) model.redo(); else model.undo();
      return;
    }
    const selection = st().selection;
    if ((e.key === 'Delete' || e.key === 'Backspace') && selection.length) {
      e.preventDefault();
      if (inLogic()) {
        const layer = logicOf(st().graph, st().view.level), inLayer = id => [...layer.nodes, ...layer.edges, ...layer.groups].some(x => x.id === id);
        const sketch = selection.filter(inLayer), others = selection.filter(id => !inLayer(id));
        if (sketch.length) act({ type: 'deleteLayerItems', layer: 'logic', ids: sketch });
        if (others.length) act({ type: 'deleteItems', ids: others });
        return;
      }
      act({ type: 'deleteItems', ids: selection });
      return;
    }
    if (e.key === 'F2' && selection.length === 1) {
      const el = viewport.querySelector(`[data-id="${CSS.escape(selection[0])}"]`);
      if (el) startEdit(el.dataset.kind, selection[0]);
    }
  });

  // ---------- toolbar ----------
  // In Logic, a new block is the person's sketch of a step; name it right away.
  const addLogicBlock = (x, y) => { const r = act({ type: 'addLayerNode', layer: 'logic', x: round(x - 105), y: round(y - 30) }); if (r?.id) requestAnimationFrame(() => startEdit('node', r.id)); };
  // The toolbar's new block goes to the middle of the view, or the nearest free place below it.
  const freeSpot = c => {
    const layer = logicPlaced(logicOf(st().graph, st().view.level)), boxes = [...layer.nodes.map(n => ({ x: n.x, y: n.y, ...logicSize(n) })), ...layer.groups.filter(g => g.w && !g.removed)];
    let y = c.y;
    for (let i = 0; i < 60 && boxes.some(b => c.x + 125 > b.x && c.x - 125 < b.x + b.w && y + 50 > b.y && y - 50 < b.y + b.h); i++) y += 30;
    return y;
  };
  $('#add-block').onclick = () => { if (readOnlyFlow()) return; const c = viewCenter(); if (inLogic()) { addLogicBlock(c.x, freeSpot(c)); return; } act({ type: 'addNode', x: round(c.x - NODE_W / 2), y: round(c.y - NODE_H / 2) }); };
  $('#add-note').onclick = () => { if (readOnlyFlow()) return;
    const c = viewCenter();
    const r = act({ type: 'addNote', x: round(c.x - NOTE_W / 2), y: round(c.y + 60), text: 'New note', ...(inLogic() ? { layer: 'logic' } : {}) });
    if (r?.id) requestAnimationFrame(() => startEdit('note', r.id));
  };
  $('#group').onclick = () => { if (readOnlyFlow()) return;
    if (inLogic()) { act({ type: 'addLayerGroup', layer: 'logic', members: st().selection.filter(id => logicNode(id)) }); return; }
    const members = [...new Set([...st().selection.filter((id) => level().nodes.some((n) => n.id === id)),...level().groups.filter(g=>st().selection.includes(g.id)).flatMap(g=>g.members)])];
    act({ type: 'addGroup', members });
  };
  $('#ungroup').onclick=()=>act({type:'ungroup',ids:st().selection});
  $('#fit').onclick = fit;
  $('#tidy').onclick = () => { act({ type: 'relayout' }); fit(); };
  $('#zoom-in').onclick = () => model.zoomAt(svg.clientWidth / 2, svg.clientHeight / 2, 1.2);
  $('#zoom-out').onclick = () => model.zoomAt(svg.clientWidth / 2, svg.clientHeight / 2, 1 / 1.2);
  $('#undo').onclick = () => model.undo();
  $('#redo').onclick = () => model.redo();
  $('#send').onclick = () => sync.send(); // ping must stay synchronous inside this click
  $('#approve').onclick = () => sync.approve();
  $('#request-plan').onclick = () => { sync.requestPlan(); render(); }; // ping stays synchronous in the click
  function activeProposal() {
    const {proposal,meta}=sync.state;
    return proposal?.baseVersion===meta?.currentVersion&&proposal?.jobId?proposal:null;
  }
  $('#preview-proposal').onclick=()=>{
    const proposal=activeProposal();
    if(!proposal)return;
    ui.previewJob=ui.previewJob===proposal.jobId?null:proposal.jobId;
    render();
  };
  $('#apply-proposal').onclick=()=>{
    const proposal=activeProposal();
    if(!proposal)return;
    const removed=proposal.removedSubgraphs??[];
    // Edits that ask for code (sketched steps, connections, things marked to remove, a group's kind) go out with Send
    // first: applying a new map would otherwise drop them.
    if(st().dirty){
      const base=sync.state.versions[sync.state.loaded],items=b=>Object.values(b?.sketch??{}).flat().map(x=>JSON.stringify({...x,files:undefined}));
      const sent=new Set(items(base&&buildBrief(base,base))),fresh=items(buildBrief(base,st().graph)).filter(x=>!sent.has(x));
      if(fresh.length){flash('Send your sketch first (the agent gets it); your moves, looks and names are kept when you apply');return;}
    }
    // DeNest's own new map replaces the old map's insides; ask only when something you made there would go.
    const yours=removed.filter(key=>{const lv=getLevel(st().graph,key);return [...(lv?.nodes??[]),...(lv?.layers?.logic?.nodes??[])].some(n=>n.by==='user'||n.blockNotes?.length)||st().graph.notes.some(n=>n.level===key);});
    const ask=proposal.engine?yours.length:removed.length;
    if(ask&&!globalThis.confirm(`Apply this proposal and remove ${ask} inner levels${proposal.engine?' that hold your work':''}?`))return;
    sync.applyProposal(proposal,removed.length>0);
  };
  $('#version').onchange = () => { ui.pick = $('#version').value; renderTop(); };
  $('#revert').onclick = async () => {
    const target = ui.pick;
    if (!target || sync.state.meta?.status === 'claude_working') return;
    if (st().dirty && !window.confirm('Discard your unsent changes and revert?')) return;
    model.markClean();
    ui.pick = null;
    await sync.revert(target);
  };
  $('#compare').onchange = () => { ui.compareWith = $('#compare').checked ? $('#compare-base').value || null : null; render(); };
  $('#compare-base').onchange = () => { if ($('#compare').checked) { ui.compareWith = $('#compare-base').value || null; render(); } };
  $('#export-json').onclick = () => sync.exportFile(`${sync.state.meta?.title ?? 'pipeline'}.json`, JSON.stringify(st().graph, null, 2));
  $('#export-png').onclick = () => exportPng();
  $('#chat-form').onsubmit = (e) => {
    e.preventDefault();
    const input = $('#chat-input');
    if (sync.postChat(input.value)) input.value = '';
  };
  $('#chat-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#chat-form').requestSubmit(); }
  });
  for (const tabs of root.querySelectorAll('.tabs')) tabs.onclick = (e) => {
    const tab = e.target.closest('[data-tab]')?.dataset.tab;
    if (tab) { if (['details','sub','blocknotes'].includes(tab)) ui.selectionTab = tab; else ui.tab = tab; renderPanel(); }
  };
  $('#crumbs').onclick = (e) => {
    const key = e.target.dataset?.level;
    if (key) { model.enterLevel(key); fit(); }
  };

  async function exportPng() {
    const bbox = viewport.getBBox();
    const pad = 20;
    const copy = svg.cloneNode(true);
    copy.querySelector('#overlay')?.remove();
    copy.querySelector('#world').removeAttribute('transform');
    const vars = getComputedStyle(document.documentElement);
    const css = SVG_CSS.replace(/var\((--[a-z-]+)\)/g, (_, name) => vars.getPropertyValue(name).trim());
    copy.insertAdjacentHTML('afterbegin', `<style>${css}</style>`);
    copy.setAttribute('viewBox', `${bbox.x - pad} ${bbox.y - pad} ${bbox.width + 2 * pad} ${bbox.height + 2 * pad}`);
    copy.setAttribute('width', bbox.width + 2 * pad);
    copy.setAttribute('height', bbox.height + 2 * pad);
    const img = new Image();
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(copy))}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = (bbox.width + 2 * pad) * 2;
    c.height = (bbox.height + 2 * pad) * 2;
    const ctx = c.getContext('2d');
    ctx.fillStyle = vars.getPropertyValue('--bg').trim() || '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.scale(2, 2);
    ctx.drawImage(img, 0, 0);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    await sync.exportFile(`${sync.state.meta?.title ?? 'pipeline'}.png`, blob);
  }

  // ---------- top bar + status ----------
  function renderStatus() {
    const s = sync.state;
    const el = $('#status');
    const parts = [];
    let isError = false;
    if (ui.flash) parts.push(ui.flash);
    if (s.connectionError) { parts.push(s.connectionError); isError = true; }
    if (s.error) { parts.push(s.error); isError = true; }
    if (s.clashes.length) parts.push(`${s.clashes.length} of your edits clashed with Claude's version (kept Claude's): ${s.clashes.map((c) => c.id).join(', ')}`);
    if (s.mode === 'offline') parts.push('Offline: changes stay in this browser');
    else if (s.mode === 'readonly') parts.push('Read-only view');
    else if (s.mode === 'loading') parts.push('Loading…');
    else if (s.meta?.status === 'claude_working' && s.meta?.statusText) parts.push(`Claude: ${s.meta.statusText}`);
    else parts.push(s.meta?.statusText || STATUS_TEXT[s.meta?.status] || '');
    const dangling = danglingPointers(st().graph).length;
    if (dangling) parts.push(`${dangling} note pointer${dangling > 1 ? 's point' : ' points'} at a deleted item`);
    // A plan waiting for the developer is one click away.
    const review = s.mode === 'live' && s.meta?.approvalVersion !== s.meta?.currentVersion && s.plans?.[s.meta?.currentVersion]?.status === 'proposed';
    const text = parts.filter(Boolean).join(' · ');
    if (el.dataset.text !== text + review) {
      el.dataset.text = text + review;
      el.textContent = text;
      if (review) { const open = document.createElement('button'); open.type = 'button'; open.className = 'primary'; open.dataset.testid = 'review-plan'; open.textContent = 'Review plan'; open.onclick = () => { model.select([]); workspace?.openPlan(); }; el.append(open); }
    }
    el.classList.toggle('error', isError);
  }

  function renderTop() {
    const s = sync.state;
    const state = st();
    $('#title').textContent = s.meta?.title ?? 'Pipeline';
    const ids = Object.keys(s.versions).sort((a, b) => Number(b.slice(1)) - Number(a.slice(1)));
    const options = ids.map((id) => `<option value="${esc(id)}">${esc(id)} · ${esc(s.versions[id].author ?? '')}</option>`).join('');
    const version = $('#version');
    if (document.activeElement !== version) {
      version.innerHTML = options;
      version.value = ui.pick ?? s.meta?.currentVersion ?? '';
    }
    const baseSel = $('#compare-base');
    if (document.activeElement !== baseSel) {
      const keep = baseSel.value || s.versions[s.meta?.currentVersion]?.parent || ids[1] || '';
      baseSel.innerHTML = options;
      baseSel.value = keep;
    }
    const live = s.mode === 'live';
    const proposal=activeProposal(),viewing=proposal&&ui.previewJob===proposal.jobId;
    $('#proposal-controls').hidden=!proposal;
    $('#preview-proposal').textContent=viewing?'Back to current graph':'Preview proposed graph';
    $('#apply-proposal').hidden=!viewing;
    $('#apply-proposal').disabled=!live||s.project?.busy||s.meta?.status==='claude_working';
    $('#apply-proposal').title=state.dirty?'Your moves, looks and names are kept on the new map':'';
    const removed=proposal?.removedSubgraphs?.length??0;
    $('#proposal-summary').textContent=proposal?`Based on ${proposal.baseVersion}${proposal.engine?' · A new DeNest map of the same code':removed?` · Removes ${removed} subgraphs`:''}${viewing?' · Green added, yellow changed, red removed':''}`:'';
    $('#revert').disabled = !live || !version.value || version.value === s.meta?.currentVersion || s.meta?.status === 'claude_working';
    $('#undo').disabled = !model.canUndo();
    $('#redo').disabled = !model.canRedo();
    const send = $('#send');
    send.hidden = s.mode === 'readonly' || s.mode === 'offline';
    const base=s.versions[s.loaded];
    if(ui.changeGraph!==state.graph||ui.changeBase!==base){ui.changeGraph=state.graph;ui.changeBase=base;ui.hasChanges=hasGraphChanges(state.graph,base);}
    send.disabled = !live || viewing || s.project?.busy || s.meta?.status === 'claude_working' || !ui.hasChanges;
    send.title=ui.hasChanges?'Send your board changes to the coding agent':'No unsent board changes';
    $('#zoom-label').textContent = `${Math.round(state.view.zoom * 100)}%`;
    for (const id of ['#export-json', '#export-png']) $(id).hidden = !sync.canExport();
    const path = levelPath(state.graph, state.view.level);
    $('#crumbs').innerHTML = path.length > 1
      ? path.map((key) => { const parent = levelPath(state.graph, key).at(-2), owner = findItem(state.graph, parent, 'node', key.slice(4)) ?? flowOf(state.graph, parent)?.nodes.find(n => n.id === key.slice(4)) ?? logicOf(state.graph, parent)?.nodes.find(n => n.id === key.slice(4)); return `<button data-level="${esc(key)}">${esc(key === ROOT ? 'Root' : clip(owner?.label ?? key, 16))}</button>`; }).join('')
      : '';
    renderStatus();
  }

  // ---------- side panel ----------
  const paneHasFocus = (pane) => root.querySelector(`[data-pane="${pane}"]`).contains(document.activeElement) && document.activeElement !== document.body;

  function renderPanel() {
    const project=sync.state.project, projectSelected=project?.selection??[];
    $('#project-selection-area').hidden=!projectSelected.length;
    if(projectSelected.length){
      $('#pipeline-area').hidden=true;$('#selection-area').hidden=true;
      const groups=project.groups??[], singleGroup=projectSelected.length===1&&groups.find(g=>g.id===projectSelected[0]);
      $('#project-selection-title').textContent=singleGroup?singleGroup.title:`${projectSelected.length} project items selected`;
      $('#project-selection-summary').textContent='Group pipelines and groups, or drag the selection into a group in the project list.';
      const disabled=project.busy||sync.state.mode!=='live';
      for(const id of ['group-project-items','delete-project-items','confirm-project-delete','project-group-name'])$('#'+id).disabled=disabled;
      $('#ungroup-project-items').disabled=disabled||!projectSelected.some(id=>groups.some(g=>g.id===id));
      $('#rename-project-group').hidden=!singleGroup;
      if(singleGroup&&document.activeElement!==$('#project-group-name'))$('#project-group-name').value=singleGroup.title;
      return;
    }
    const selected = st().selection;
    const sidebarSelection = `${sync.state.project?.activeId ?? ''}:${st().view.level}:${selected.join(',')}`;
    if (ui.sidebarSelection !== sidebarSelection) {
      ui.sidebarSelection = sidebarSelection;
      $('#panel').scrollTop = 0;
    }
    // A Logic block has the same tabs as a Calls block: Details, Notes, and its inside.
    const selectedNode = selected.length === 1 && (findItem(st().graph, st().view.level, 'node', selected[0]) ?? logicNode(selected[0]) ?? anyGroup(selected[0]));
    const selectedItem = selected.length === 1 && (selectedNode || findItem(st().graph, st().view.level, 'edge', selected[0]) || findItem(st().graph, st().view.level, 'group', selected[0]) || st().graph.notes.find(n=>n.id===selected[0]));
    if (!selectedNode || !ui.selectionTab) ui.selectionTab='details';
    $('#selection-area').hidden = selected.length === 0;
    $('#pipeline-area').hidden = selected.length > 0;
    const arrow = selected.length === 1 && logicEdge(selected[0]);
    const frame = selected.length === 1 && inLogic() && logicOf(st().graph, st().view.level).groups.find(g => g.id === selected[0]);
    const flowSelected = selected.length === 1 && (logicNode(selected[0]) ?? anyGroup(selected[0]) ?? (arrow ? { label: arrow.label ? `Arrow: ${arrow.label}` : 'Arrow' } : null) ?? (frame ? { label: frame.label } : null) ?? flowNode(selected[0]));
    $('#selection-title').textContent = flowSelected ? flowSelected.label : selectedNode ? `${selectedNode.label}’s block` : selectedItem ? (selectedItem.label || clip(selectedItem.text, 50) || selected[0]) : `${selected.length} items selected`;
    $('[data-tab="sub"]').hidden = !selectedNode || !!anyGroup(selected[0]);
    $('[data-tab="blocknotes"]').hidden = !selectedNode;
    $('[data-tab="blocknotes"]').textContent = `Notes${selectedNode?.blockNotes?.length ? ' · '+selectedNode.blockNotes.length : ''}`;
    for (const b of root.querySelectorAll('.tabs button')) b.setAttribute('aria-selected', String(b.dataset.tab === (['details','sub','blocknotes'].includes(b.dataset.tab) ? ui.selectionTab : ui.tab)));
    for (const sec of root.querySelectorAll('[data-pane]')) sec.hidden = sec.dataset.pane !== (['details','sub','blocknotes'].includes(sec.dataset.pane) ? ui.selectionTab : ui.tab);
    const s = sync.state;
    const state = st();

    $('#chat-log').innerHTML = s.chat.map((m, i) => {
      const key = (s.project?.activeId ?? 'main') + ':' + (m.id ?? i);
      const words = String(m.text ?? '').trim().split(/\s+/);
      const expanded = expandedMessages.has(key), long = words.length > 12;
      return '<div class="msg role-' + esc(m.role) + '" data-testid="chat-msg"><strong>' + (m.role === 'claude' ? 'Claude' : 'You') + '</strong><div class="msg-text">' + esc(long && !expanded ? words.slice(0,12).join(' ') + '…' : m.text) + '</div>' + (long ? '<button class="msg-toggle" data-message="' + esc(key) + '" aria-expanded="' + expanded + '" title="Show ' + (expanded ? 'less' : 'more') + '">' + icon(expanded ? 'up' : 'down') + '<span>' + (expanded ? 'Less' : 'More') + '</span></button>' : '') + '</div>';
    }).join('') || '<p>No messages yet.</p>';
    $('#chat-log').onclick = e => {
      const key = e.target.closest('[data-message]')?.dataset.message;
      if (!key) return;
      expandedMessages.has(key) ? expandedMessages.delete(key) : expandedMessages.add(key);
      renderPanel();
    };
    $('#chat-input').disabled = s.mode !== 'live';

    const plan = s.plans[s.meta?.currentVersion];
    $('#plan-body').innerHTML = plan ? `<small>Graph ${esc(plan.version??s.meta.currentVersion)}</small>`+mdToHtml(plan.markdown) : '<p>No plan for this version yet.</p>';
    const reqPlan = $('#request-plan');
    reqPlan.innerHTML = icon('plan') + '<span>' + (plan ? 'Rewrite plan' : 'Write plan for this version') + '</span>';
    reqPlan.disabled = s.mode !== 'live' || s.meta?.status === 'claude_working';
    reqPlan.hidden = s.mode !== 'live';
    $('#approve').disabled = !plan || s.mode !== 'live' || s.meta?.status !== 'waiting_user';
    renderReview();

    $('#notes-list').innerHTML = state.graph.notes.map((p) => {
      const targets = p.pointers.map((ptr) => findItem(state.graph, ptr.level, ptr.kind, ptr.target)?.label ?? `${ptr.kind} ${ptr.target}`).join(', ');
      return `<li data-note="${esc(p.id)}"><strong>${esc(p.status)}</strong> ${esc(clip(p.text, 60))}<br><small>→ ${esc(targets || 'no pointers')}</small></li>`;
    }).join('') || '<li>No notes.</li>';

    renderBlockNotes(state);
    renderDetails(state);
    renderSub(state);
  }

  $('#notes-list').onclick = (e) => {
    const id = e.target.closest('li')?.dataset.note;
    const note = id && st().graph.notes.find((n) => n.id === id);
    if (!note) return;
    model.enterLevel(note.level);
    model.select([id]);
  };
  $('#back-to-pipeline').onclick = () => model.select([]);

  let blockNotesKey = null;
  const noteDrafts=new Map();
  const editingNotes=new Set();
  $('#block-notes').addEventListener('input',e=>{const field=e.target.dataset.blockNoteText||'new';noteDrafts.set(`${blockNotesKey}:${field}`,e.target.value);});
  function renderBlockNotes(state) {
    const node = state.selection.length === 1 && (findItem(state.graph,state.view.level,'node',state.selection[0]) ?? logicNode(state.selection[0]) ?? anyGroup(state.selection[0]));
    const identity = `${sync.state.project?.activeId ?? 'main'}:${state.view.level}:${node?.id ?? ''}`;
    const box = $('#block-notes');
    box.hidden = !node;
    if (identity === blockNotesKey && box.contains(document.activeElement)) return;
    blockNotesKey = identity;
    if (!node) { box.innerHTML='<p>Select a block to manage its notes.</p>'; return; }
    const notes = node.blockNotes ?? [];
    box.innerHTML=`<p class="block-note-summary">Notes attached to this block</p>
      <div class="block-note-list">${notes.map(p=>`<article class="block-note" data-note-id="${esc(p.id)}">${editingNotes.has(identity+':'+p.id)?`<label>Note<textarea aria-label="Edit note" data-block-note-text="${esc(p.id)}">${esc(noteDrafts.get(identity+':'+p.id)??p.text)}</textarea></label>`:`<p class="block-note-copy">${esc(p.text)}</p>`}<div><button data-note-action="${editingNotes.has(identity+':'+p.id)?'save':'edit'}" data-note-id="${esc(p.id)}">${editingNotes.has(identity+':'+p.id)?'Save':'Edit'}</button> <button data-note-action="delete" data-note-id="${esc(p.id)}">Delete note</button></div></article>`).join('') || '<p>No block notes yet.</p>'}</div>
      <form id="add-block-note-form"><label>New note<textarea id="new-block-note" aria-label="New block note" required>${esc(noteDrafts.get(`${identity}:new`) ?? '')}</textarea></label><button type="submit">Add note</button></form>`;
  }
  $('#block-notes').addEventListener('submit',e=>{
    e.preventDefault();
    const input=$('#new-block-note');
    if (!input?.value.trim()) return;
    const text=input.value; noteDrafts.delete(`${blockNotesKey}:new`); input.value=''; document.activeElement?.blur();
    act({type:'addBlockNote',nodeId:st().selection[0],text});
  });
  $('#block-notes').addEventListener('click',e=>{
    const button=e.target.closest('[data-note-action]'); if(!button) return;
    const id=button.dataset.noteId;
    if(button.dataset.noteAction==='edit'){editingNotes.add(`${blockNotesKey}:${id}`);document.activeElement?.blur();renderBlockNotes(st());return;}
    noteDrafts.delete(`${blockNotesKey}:${id}`);editingNotes.delete(`${blockNotesKey}:${id}`);
    const text=button.closest('article').querySelector('textarea')?.value;
    document.activeElement?.blur();
    if(button.dataset.noteAction==='save') act({type:'updateBlockNote',nodeId:st().selection[0],id,text});
    else act({type:'deleteBlockNote',nodeId:st().selection[0],id});
  });

  const sizeFields=(item,note)=>`<div class="size-fields"><label>Width<input type="number" data-size="width" aria-label="Width" min="${note?120:100}" max="2000" value="${note?noteWidth(item):nodeWidth(item)}"></label><label>Height<input type="number" data-size="height" aria-label="Height" min="48" max="2000" value="${note?noteHeight(item):nodeHeight(item)}"></label></div>`;
  function renderDetails(state) {
    const shownLogic = state.selection.length === 1 && logicNode(state.selection[0]);
    if (shownLogic) { renderLogicDetails(shownLogic); return; }
    const shownArrow = state.selection.length === 1 && logicEdge(state.selection[0]);
    if (shownArrow) { renderLogicEdgeDetails(shownArrow); return; }
    const shownFrame = state.selection.length === 1 && anyGroup(state.selection[0]);
    if (shownFrame) { renderLogicGroupDetails(shownFrame); return; }
    const shownFlow = state.selection.length === 1 && flowNode(state.selection[0]);
    if (shownFlow) { renderFlowDetails(shownFlow); return; }
    const ids = state.selection;
    const key = `${ids.join(',')}|${model.canUndo()}|${state.graph === ui.detailsGraph}`;
    if (paneHasFocus('details') || key === ui.detailsKey) return;
    ui.detailsKey = key;
    ui.detailsGraph = state.graph;
    const box = $('#details');
    if (ids.length !== 1) {
      box.innerHTML = ids.length ? `<p>${ids.length} items selected.</p><button data-act="group">Group blocks</button> <button data-act="delete">Delete</button>` : '<p>Select a block, connection, group or note.</p>';
      return;
    }
    const id = ids[0];
    const note = state.graph.notes.find((n) => n.id === id);
    if (note) {
      box.innerHTML = `<label>Note<textarea data-field="text" data-testid="detail-label">${esc(note.text)}</textarea></label>
        <button data-act="status" data-testid="note-status">${note.status === 'open' ? 'Mark resolved' : 'Reopen'}</button>
        <div>${note.pointers.map((ptr, i) => `<div>→ ${esc(findItem(state.graph, ptr.level, ptr.kind, ptr.target)?.label ?? `${ptr.kind} ${ptr.target} (deleted)`)} <button data-act="detach" data-index="${i}" data-testid="detach-pointer-${i}">Detach</button></div>`).join('') || '<small>Drag the dot on the note onto a block, connection or group.</small>'}</div>
        <button data-act="delete">Delete note</button>${sizeFields(note,true)}`;
      return;
    }
    const kind = viewport.querySelector(`[data-id="${CSS.escape(id)}"]`)?.dataset.kind;
    const item = kind && findItem(state.graph, state.view.level, kind, id);
    if (!item) { box.innerHTML = ''; return; }
    if (kind === 'node') {
      box.innerHTML = `<label class="desc-field">Description<textarea data-field="desc" data-testid="detail-desc" placeholder="What this block does">${esc(item.desc ?? '')}</textarea></label>
        <label>Label<input data-field="label" data-testid="detail-label" value="${esc(item.label)}"></label>
        <label>Kind<select data-field="kind" data-testid="detail-kind">${NODE_KINDS.map((k) => `<option${k === item.kind ? ' selected' : ''}>${k}</option>`).join('')}</select></label>
        <label>Color<input type="color" data-field="color" value="${esc(item.color ?? '#ffffff')}"></label>
        <label>Code reference<input data-field="ref" data-testid="detail-ref" value="${esc(item.ref ?? '')}"></label>
        <div><button data-act="duplicate">Duplicate</button> <button data-act="delete">Delete</button></div>`;
      if (item.by === 'agent') box.insertAdjacentHTML('afterbegin', '<p class="agent-note">Added by the coding agent, not mapped by DeNest.</p>');
      if (item.link) box.insertAdjacentHTML('afterbegin', `<p class="link-note">Stands for a block shown ${item.link.pipeline ? 'in another pipeline' : 'on another level'}. <button data-act="jump">${icon('jump')}<span>Go there</span></button></p>`);
    } else {
      box.innerHTML = `<label>Label<input data-field="label" data-testid="detail-label" value="${esc(item.label ?? '')}"></label><button data-act="delete">Delete</button>`;
    }
    box.dataset.kind = kind;
    if(kind==='node')box.insertAdjacentHTML('beforeend',sizeFields(item,false));
    fitDescription();
  }
  // The description shows all of a short text without spare space, and a longer one in a taller box that can grow
  // further by dragging its bottom edge (height only).
  function fitDescription() {
    const area = $('#details textarea[data-field="desc"]');
    // Browsers that size a text box to its content do it in CSS; others are sized here once the box is visible.
    if (!area || globalThis.CSS?.supports?.('field-sizing', 'content')) return;
    const fit = () => { area.style.height = 'auto'; area.style.height = `${Math.min(260, Math.max(48, area.scrollHeight + 4))}px`; };
    if (area.offsetParent) { requestAnimationFrame(fit); return; }
    const watch = new IntersectionObserver((entries) => { if (entries.some(entry => entry.isIntersecting)) { watch.disconnect(); fit(); } });
    watch.observe(area);
  }
  $('#details').addEventListener('input', (e) => {
    if (e.target.dataset.field !== 'desc' || e.target.dataset.userSized || globalThis.CSS?.supports?.('field-sizing', 'content')) return;
    e.target.style.height = 'auto'; e.target.style.height = `${Math.min(260, e.target.scrollHeight + 4)}px`;
  });
  // Once the person drags the box taller, their height stays.
  $('#details').addEventListener('pointerup', (e) => { if (e.target.dataset?.field === 'desc' && e.target.style.height) e.target.dataset.userSized = '1'; });

  // A Flow box: what it is, where its code is, and the ways to go from here. Editing happens in Calls.
  function renderFlowDetails(n) {
    const key = 'flow:' + n.id + ':' + (n.child ?? '') + ':' + n.label;
    if (ui.detailsKey === key) return;
    ui.detailsKey = key;
    const twin = n.room && level().nodes.find(x => x.engine?.unit === n.room);
    const kind = n.kind === 'phase' ? 'Phase' : n.kind === 'decision' ? 'Either/or' : n.library ? 'Library call' : n.uncertain && !n.room ? 'Not followed' : n.kind === 'sink' ? 'End or later' : 'Step';
    $('#details').innerHTML = `<p class="flow-kind">${esc(kind)}${n.uncertain && n.room ? ' · not certain' : ''}</p>
      <p class="flow-desc">${esc(n.desc || '')}</p>
      ${n.ref ? `<p class="flow-ref">Code: <code>${esc(n.ref)}</code></p>` : ''}
      ${twin?.blockNotes?.length ? `<p class="flow-notes">${twin.blockNotes.length} note${twin.blockNotes.length > 1 ? 's' : ''} on this function (edit them in Calls).</p>` : ''}
      <div class="flow-actions">
        ${n.phase ? '<button data-act="open-phase">Open phase</button>' : ''}
        ${n.child ? '<button data-act="open-inside" class="primary">Open inside</button>' : n.expandable ? '<button data-act="map-inside" class="primary">Map inside</button>' : ''}
        ${twin ? '<button data-act="show-calls">Show in Calls</button>' : ''}
      </div>`;
  }
  // A Logic block: what it does first, then the data it takes in and gives out (each a link to the block at the other
  // end), its code, and how it looks. The map is DeNest's; only the look is the person's.
  const LOGIC_BG = ['', '#e8f0ff', '#e6f6ef', '#fff1d6', '#fde8ec', '#efe9ff', '#24334b'];
  const LOGIC_FG = ['', '#24334b', '#1f5fbf', '#1d7a55', '#9a5b00', '#b03a52', '#ffffff'];
  function renderLogicDetails(n) {
    const key = 'logic:' + n.id + ':' + (n.child ?? '') + ':' + n.label + ':' + JSON.stringify(n.style ?? {}) + ':' + !!n.removed + ':' + (n.desc ?? '') + ':' + (n.ins ?? []).join() + (n.outs ?? []).join() + ':' + (n.told?.id ?? '') + ':' + (ui.wrongOpen === n.id);
    if (ui.detailsKey === key) return;
    ui.detailsKey = key;
    const layer = logicOf(st().graph, st().view.level), name = id => layer.nodes.find(x => x.id === id)?.label ?? id;
    const twin = n.room && level().nodes.find(x => x.engine?.unit === n.room);
    const kind = { input: 'Comes in', portal: n.portal === 'in' ? 'Comes in from one level up' : 'Goes out, one level up', result: 'Result', error: 'Error end',
      region: n.group === 'choice' ? 'Several options' : 'Part of this function', library: 'Library call', component: 'Call on an object', store: 'Stored on the object' }[n.kind] ?? 'Step';
    const row = (e, other) => `<div><span class="data">${esc(e.label || (e.kind === 'fail' ? 'fails' : '·'))}</span>${other === n.id ? 'itself (goes around again)' : `<a data-logic-goto="${esc(other)}">${esc(name(other))}</a>`}</div>`;
    const ins = layer.edges.filter(e => e.to === n.id).map(e => row(e, e.from)).join('') || '<div class="muted">Nothing</div>';
    const outs = layer.edges.filter(e => e.from === n.id).map(e => row(e, e.to)).join('') || '<div class="muted">Nothing</div>';
    const style = n.style ?? {}, swatches = (list, current, attr) => list.map(c => `<button type="button" class="${c ? '' : 'auto'}" ${attr}="${c}" aria-pressed="${(current ?? '') === c}" title="${c || 'Default'}"${c ? ` style="background:${c}"` : ''}></button>`).join('');
    $('#details').innerHTML = `<p class="flow-kind">${esc(kind)}${n.when ? ' · runs ' + esc(n.when) : ''}${n.uncertain && n.group !== 'choice' ? ' · not certain' : ''}</p>
      ${n.by === 'user' ? `<p class="muted">Your sketch: Send asks the coding agent to build this step.</p>` : n.removed ? `<p class="muted">Marked to remove: Send asks the coding agent to take this step out.</p>` : n.renamedFrom ? `<p class="muted">Renamed from “${esc(n.renamedFrom)}”.</p>` : ''}
      ${['input', 'portal'].includes(n.kind) ? '' : `<label>Name <input data-logic-name value="${esc(n.label)}" maxlength="60"></label>`}
      ${['input', 'portal'].includes(n.kind) ? `<p class="flow-desc">${esc(n.desc || '')}</p>` : `<label>${n.by === 'user' ? 'What it should do' : 'Description'}<textarea data-logic-desc rows="3" placeholder="${n.by === 'user' ? 'Describe the step for the agent' : 'What this step does'}">${esc(n.desc || '')}</textarea></label>`}
      <div class="flow-actions">
        ${n.link ? '<button data-act="open-inside" class="primary">Go there</button>' : n.child ? '<button data-act="open-inside" class="primary">Open inside</button>' : n.room ? '<button data-act="map-inside" class="primary">Map inside</button>' : ''}
        ${unknownCall(n) ? '<button data-logic-ask class="primary">Ask your agent what runs here</button>' : ''}
        ${twin ? '<button data-act="show-calls">Show in Calls</button>' : ''}
        ${n.call && ui.wrongOpen !== n.id ? '<button data-logic-wrong>Map is wrong here</button>' : ''}
        ${['input', 'portal'].includes(n.kind) ? '' : n.removed ? '<button data-logic-keep>Keep it</button>' : `<button data-logic-remove>${n.by === 'user' ? 'Delete' : 'Mark to remove'}</button>`}
      </div>
      ${ui.wrongOpen === n.id ? `<div class="map-wrong"><label>What is wrong?<textarea data-logic-wrong-text rows="3" maxlength="1000" placeholder="For example: there are 4 heads, not 2"></textarea></label>
        <div class="flow-actions"><button data-logic-wrong-send class="primary">Tell your agent</button><button data-logic-wrong-cancel>Cancel</button></div><p class="muted">This corrects the map, not your code. Your agent checks the code, and DeNest draws the map again.</p></div>` : ''}
      ${n.told ? `<div class="told"><p>${n.told.from === 'developer' ? 'You said this' : 'Your coding agent found this'}${n.told.checked ? `${n.told.from === 'developer' ? '. The names are in the code' : ', and it was checked in the code'}${n.told.evidence?.length ? ': ' + n.told.evidence.slice(0, 3).map(place => `<code>${esc(place)}</code>`).join(', ') : ''}.` : '. The code does not confirm it yet.'}</p><button data-logic-forget="${esc(n.told.id)}">Forget this</button></div>` : ''}
      <h4>Takes in</h4><div class="logic-io">${ins}</div>
      <h4>Gives out</h4><div class="logic-io">${outs}</div>
      ${n.ref ? `<p class="flow-ref">Code: <code>${esc(n.ref)}</code></p>` : ''}
      <h4>Appearance</h4>
      <label>Shape <select data-logic-shape><option value="box">Box</option></select></label>
      <p class="muted">Background</p><div class="logic-style">${swatches(LOGIC_BG, style.bg, 'data-logic-bg')}<input type="color" data-logic-pick="bg" value="${esc(style.bg || '#ffffff')}" aria-label="Any background color"></div>
      <p class="muted">Text</p><div class="logic-style">${swatches(LOGIC_FG, style.fg, 'data-logic-fg')}<input type="color" data-logic-pick="fg" value="${esc(style.fg || '#24334b')}" aria-label="Any text color"></div>
      ${n.style ? '<button data-logic-reset>Reset look</button>' : ''}`;
  }
  const styleLogic = patch => {
    const id = st().selection[0], n = id && logicNode(id), arrow = id && !n && logicEdge(id);
    if (!n && !arrow) return;
    const next = patch === null ? {} : { ...((n ?? arrow).style ?? {}), ...patch };
    for (const k of Object.keys(next)) if (!next[k]) delete next[k];
    ui.detailsKey = null;
    act({ type: n ? 'styleLayerNode' : 'styleLayerEdge', layer: 'logic', id, style: next });
  };
  // An arrow: what it carries and what kind of arrow it is, the blocks at both ends, and how it looks.
  const LOGIC_LINE = ['', '#7d97c0', '#416be5', '#2d8a67', '#b98927', '#bd4f62', '#8a63d2'];
  const arrowKinds = {
    data: ['Data', 'This data is made by the first block and used by the second.'],
    cross: ['Crosses a level', 'This data comes from, or goes to, a block on another level.'],
    state: ['Stored state', 'Saved on the object by one step and read by another, possibly in another method.'],
    loop: ['Goes around again', 'Made late in a loop and used again on its next round.'],
    fail: ['Fails', 'The flow ends in an error here.'],
  };
  function renderLogicEdgeDetails(e) {
    const key = 'logic-edge:' + e.id + ':' + JSON.stringify(e.style ?? {}) + ':' + !!e.removed + ':' + e.label;
    if (ui.detailsKey === key) return;
    ui.detailsKey = key;
    const layer = logicOf(st().graph, st().view.level), name = id => layer.nodes.find(x => x.id === id)?.label ?? id;
    const [kind, about] = arrowKinds[e.kind] ?? arrowKinds.data, style = e.style ?? {};
    const names = (e.names?.length ? e.names : e.label ? e.label.split(', ') : []);
    const swatches = LOGIC_LINE.map(c => `<button type="button" class="${c ? '' : 'auto'}" data-logic-line-color="${c}" aria-pressed="${(style.color ?? '') === c}" title="${c || 'Default'}"${c ? ` style="background:${c}"` : ''}></button>`).join('');
    $('#details').innerHTML = `<p class="flow-kind">${esc(kind)}</p>
      <p class="flow-desc">${e.by === 'user' ? 'Your sketch: Send asks the coding agent to pass this data between the two blocks.' : e.removed ? 'Marked to remove: Send asks the coding agent to stop passing this data.' : esc(about)}${e.condition ? ' When: ' + esc(e.condition) + '.' : ''}</p>
      ${e.by === 'user' ? `<label>Data it carries <input data-logic-data value="${esc(e.label || '')}" maxlength="60" placeholder="for example: features"></label>`
        : `<h4>Carries</h4><div class="logic-io">${names.length ? names.map(x => `<div><span class="data">${esc(x)}</span></div>`).join('') : '<div class="muted">Nothing named</div>'}</div>`}
      <div class="flow-actions">${e.removed ? '<button data-logic-keep>Keep it</button>' : `<button data-logic-remove>${e.by === 'user' ? 'Delete' : 'Mark to remove'}</button>`}</div>
      <h4>From</h4><div class="logic-io"><div><a data-logic-goto="${esc(e.from)}">${esc(name(e.from))}</a></div></div>
      <h4>To</h4><div class="logic-io"><div>${e.from === e.to ? 'itself (goes around again)' : `<a data-logic-goto="${esc(e.to)}">${esc(name(e.to))}</a>`}</div></div>
      <h4>Appearance</h4>
      <p class="muted">Color</p><div class="logic-style">${swatches}<input type="color" data-logic-line-pick value="${esc(style.color || '#7d97c0')}" aria-label="Any line color"></div>
      <label>Line <select data-logic-line><option value="">As its kind</option>${['solid', 'dashed', 'dotted'].map(v => `<option value="${v}"${style.line === v ? ' selected' : ''}>${v[0].toUpperCase() + v.slice(1)}</option>`).join('')}</select></label>
      ${e.style ? '<p><button data-logic-reset>Reset look</button></p>' : ''}`;
  }
  $('#details').addEventListener('click', (e) => {
    const go = e.target.closest?.('[data-logic-goto]');
    if (go) { e.stopImmediatePropagation(); const id = go.dataset.logicGoto, target = logicNode(id); if (target?.link) { jumpToLogic(target.link); return; } ui.highlight = id; model.select([id]); setTimeout(() => { if (ui.highlight === id) { ui.highlight = null; renderCanvas(); } }, 1600); return; }
    const bg = e.target.closest?.('[data-logic-bg]'), fg = e.target.closest?.('[data-logic-fg]');
    if (bg || fg) { e.stopImmediatePropagation(); styleLogic(bg ? { bg: bg.dataset.logicBg } : { fg: fg.dataset.logicFg }); return; }
    const lineColor = e.target.closest?.('[data-logic-line-color]');
    if (lineColor) { e.stopImmediatePropagation(); styleLogic({ color: lineColor.dataset.logicLineColor }); return; }
    if (e.target.closest?.('[data-logic-reset]')) { e.stopImmediatePropagation(); styleLogic(null); return; }
    // Sketch: remove (yours are deleted, DeNest's marked to remove) or keep what was marked.
    if (e.target.closest?.('[data-logic-remove]')) { e.stopImmediatePropagation(); ui.detailsKey = null; act({ type: 'deleteLayerItems', layer: 'logic', ids: [st().selection[0]] }); return; }
    const picked = st().selection[0];
    if (e.target.closest?.('[data-logic-ask]')) { e.stopImmediatePropagation(); askAgent(picked); return; }
    if (e.target.closest?.('[data-logic-wrong]')) { e.stopImmediatePropagation(); ui.wrongOpen = picked; ui.detailsKey = null; renderPanel(); $('#details [data-logic-wrong-text]')?.focus(); return; }
    if (e.target.closest?.('[data-logic-wrong-cancel]')) { e.stopImmediatePropagation(); ui.wrongOpen = null; ui.detailsKey = null; renderPanel(); return; }
    if (e.target.closest?.('[data-logic-wrong-send]')) { e.stopImmediatePropagation(); const box = $('#details [data-logic-wrong-text]'), text = box?.value.trim(); if (text) askAgent(picked, text); else box?.focus(); return; }
    const forget = e.target.closest?.('[data-logic-forget]');
    if (forget) { e.stopImmediatePropagation(); if (sync.forgetFact(forget.dataset.logicForget)) flash('Forgotten. DeNest draws the map again from the code'); return; }
    if (e.target.closest?.('[data-logic-keep]')) { e.stopImmediatePropagation(); ui.detailsKey = null; act({ type: 'restoreLayerItems', layer: groupLayer(st().selection[0]) ?? 'logic', ids: [st().selection[0]] }); return; }
    if (e.target.closest?.('[data-logic-ungroup]')) { e.stopImmediatePropagation(); ui.detailsKey = null; act({ type: 'deleteLayerItems', layer: groupLayer(st().selection[0]) ?? 'logic', ids: [st().selection[0]] }); return; }
    const action = e.target.closest?.('[data-act]')?.dataset.act, id = st().selection[0];
    if (!['open-phase', 'open-inside', 'map-inside', 'show-calls'].includes(action) || !id) return;
    e.stopImmediatePropagation();
    if (action === 'show-calls') { const room = flowRoomOf(id) ?? logicRoomOf(id); switchLayer('calls'); const twin = room && roomBox(room); if (twin) model.select([twin]); return; }
    openFlowNode(id);
  }, true);
  $('#details').addEventListener('change', (e) => {
    const pick = e.target.dataset?.logicPick;
    if (pick) { e.stopImmediatePropagation(); styleLogic({ [pick]: e.target.value }); return; }
    if (e.target.dataset?.logicLinePick != null) { e.stopImmediatePropagation(); styleLogic({ color: e.target.value }); return; }
    if (e.target.dataset?.logicLine != null) { e.stopImmediatePropagation(); styleLogic({ line: e.target.value }); return; }
    // Names and descriptions typed in the panel.
    const id = st().selection[0];
    if (e.target.dataset?.logicName != null && e.target.value.trim()) { e.stopImmediatePropagation(); ui.detailsKey = null; act({ type: 'updateLayerNode', layer: 'logic', id, patch: { label: e.target.value } }); return; }
    if (e.target.dataset?.logicDesc != null) { e.stopImmediatePropagation(); ui.detailsKey = null; act({ type: 'updateLayerNode', layer: 'logic', id, patch: { desc: e.target.value } }); return; }
    if (e.target.dataset?.logicData != null) { e.stopImmediatePropagation(); ui.detailsKey = null; act({ type: 'updateLayerEdge', layer: 'logic', id, patch: { label: e.target.value } }); return; }
    if (e.target.dataset?.logicGroupName != null && e.target.value.trim()) { e.stopImmediatePropagation(); ui.detailsKey = null; act({ type: 'updateLayerGroup', layer: groupLayer(id) ?? 'logic', id, patch: { label: e.target.value } }); }
  }, true);
  // A frame in Logic: DeNest's (a loop, work that runs together) or a group you made.
  // A group, DeNest's or yours: its kind, name, description and look, folded or open. Changing the kind of one of
  // DeNest's (or making a group of a kind) asks the agent to change the code; the rest only changes the map.
  function renderLogicGroupDetails(g) {
    const key = 'logic-group:' + JSON.stringify([g.id, g.label, g.kind, g.desc, g.style, g.folded, g.removed, g.members.length]);
    if (ui.detailsKey === key) return;
    ui.detailsKey = key;
    const flow = !!flowGroup(g.id), layer = flow ? flowOf(st().graph, st().view.level) : logicOf(st().graph, st().view.level), name = id => layer.nodes.find(x => x.id === id)?.label ?? id;
    const kind = g.kind === 'user' ? 'plain' : g.kind, [mark, word] = flow ? ['▢', { loop: 'Repeats', inside: 'Runs inside a call', phase: 'Phase' }[g.kind] ?? 'Frame'] : groupWord(kind), look = g.style ?? {};
    const swatches = (list, current, attr) => list.map(c => `<button type="button" class="${c ? '' : 'auto'}" ${attr}="${c}" aria-pressed="${(current ?? '') === c}" title="${c || 'Default'}"${c ? ` style="background:${c}"` : ''}></button>`).join('');
    const said = g.by === 'user' ? (kind === 'plain' ? 'Your group: it only changes the map.' : `Your group, marked "${word}": Send asks the coding agent to make the code work this way.`)
      : g.removed ? 'Ungrouped: the steps stay; only the frame is gone from your map.'
      : g.kindFrom ? `You changed this from "${groupWord(g.kindFrom)[1]}" to "${word}": Send asks the coding agent to change the code.` : g.renamedFrom ? `Renamed from “${esc(g.renamedFrom)}”.` : '';
    $('#details').innerHTML = `<p class="flow-kind">${mark} ${esc(word)}${g.by === 'user' ? ' · yours' : ''}</p>
      ${said ? `<p class="muted">${said}</p>` : ''}
      <label>Name <input data-logic-group-name value="${esc(g.label)}" maxlength="60"></label>
      ${flow ? '' : `<label>Kind <select data-logic-group-kind>${Object.entries(GROUP_WORD).filter(([k]) => k !== 'user').map(([k, [m, w]]) => `<option value="${k}"${k === kind ? ' selected' : ''}>${m} ${w}</option>`).join('')}</select></label>`}
      <label>Description<textarea data-logic-group-desc rows="3" placeholder="What this part does">${esc(g.desc || '')}</textarea></label>
      <div class="flow-actions">
        ${g.removed ? '<button data-logic-keep>Group again</button>' : `${flow ? '' : `<button data-logic-fold>${g.folded ? 'Unfold' : 'Fold'}</button>`}<button data-logic-ungroup>Ungroup</button>`}
      </div>
      <h4>Holds</h4><div class="logic-io">${g.members.map(id => `<div><a data-logic-goto="${esc(id)}">${esc(name(id))}</a></div>`).join('')}</div>
      <h4>Appearance</h4>
      <p class="muted">Background</p><div class="logic-style">${swatches(LOGIC_BG, look.bg, 'data-logic-group-bg')}<input type="color" data-logic-group-pick="bg" value="${esc(look.bg || '#ffffff')}" aria-label="Any background color"></div>
      <p class="muted">Border</p><div class="logic-style">${swatches(LOGIC_LINE, look.border, 'data-logic-group-border')}<input type="color" data-logic-group-pick="border" value="${esc(look.border || '#7d97c0')}" aria-label="Any border color"></div>
      ${g.style ? '<button data-logic-group-reset>Reset look</button>' : ''}`;
  }
  const groupPatch = patch => { const id = st().selection[0], layer = groupLayer(id); if (!layer) return false; ui.detailsKey = null; act({ type: 'updateLayerGroup', layer, id, patch }); return true; };
  $('#details').addEventListener('click', (e) => {
    const g = anyGroup(st().selection[0]);
    if (!g) return;
    const bg = e.target.closest?.('[data-logic-group-bg]'), border = e.target.closest?.('[data-logic-group-border]');
    if (bg || border) { e.stopImmediatePropagation(); groupPatch({ style: { ...(g.style ?? {}), ...(bg ? { bg: bg.dataset.logicGroupBg } : { border: border.dataset.logicGroupBorder }) } }); return; }
    if (e.target.closest?.('[data-logic-group-reset]')) { e.stopImmediatePropagation(); groupPatch({ style: null }); return; }
    if (e.target.closest?.('[data-logic-fold]')) { e.stopImmediatePropagation(); groupPatch({ folded: !g.folded }); }
  }, true);
  $('#details').addEventListener('change', (e) => {
    const g = anyGroup(st().selection[0]);
    if (g && e.target.dataset?.logicGroupName != null && e.target.value.trim()) { e.stopImmediatePropagation(); groupPatch({ label: e.target.value }); return; }
    if (!g) return;
    const pick = e.target.dataset?.logicGroupPick;
    if (pick) { e.stopImmediatePropagation(); groupPatch({ style: { ...(g.style ?? {}), [pick]: e.target.value } }); return; }
    if (e.target.dataset?.logicGroupKind != null) { e.stopImmediatePropagation(); groupPatch({ kind: e.target.value }); return; }
    if (e.target.dataset?.logicGroupDesc != null) { e.stopImmediatePropagation(); groupPatch({ desc: e.target.value }); }
  }, true);

  $('#details').addEventListener('change', (e) => {
    if(e.target.dataset.size){const box=$('#details');const width=Number(box.querySelector('[data-size="width"]').value),height=Number(box.querySelector('[data-size="height"]').value);ui.detailsKey=null;act({type:'resizeItem',id:st().selection[0],width,height});return;}
    const field = e.target.dataset.field;
    const id = st().selection[0];
    if (!field || !id) return;
    const isNote = st().graph.notes.some((n) => n.id === id);
    const kind = isNote ? 'note' : $('#details').dataset.kind;
    const type = { node: 'updateNode', note: 'updateNote', edge: 'updateEdge', group: 'updateGroup' }[kind];
    ui.detailsKey = null;
    act({ type, id, patch: { [field]: e.target.value } });
  });
  $('#details').addEventListener('click', (e) => {
    const a = e.target.closest?.('[data-act]')?.dataset.act;
    const ids = st().selection;
    if (!a) return;
    ui.detailsKey = null;
    if (a === 'delete') act({ type: 'deleteItems', ids });
    if (a === 'group') act({ type: 'addGroup', members: ids.filter((id) => level().nodes.some((n) => n.id === id)) });
    if (a === 'duplicate') act({ type: 'duplicateNodes', ids });
    if (a === 'jump') { const n = findItem(st().graph, st().view.level, 'node', ids[0]); if (n?.link) jumpTo(n.link); }
    if (a === 'status') {
      const note = st().graph.notes.find((n) => n.id === ids[0]);
      act({ type: 'updateNote', id: ids[0], patch: { status: note.status === 'open' ? 'resolved' : 'open' } });
    }
    if (a === 'detach') act({ type: 'removePointer', noteId: ids[0], index: Number(e.target.dataset.index) });
  });

  function renderSub(state) {
    const id = state.selection[0];
    const n = id && (findItem(state.graph, state.view.level, 'node', id) ?? logicNode(id));
    const box = $('#sub');
    if (!n) { box.innerHTML = '<p>Select a block to see its inner pipeline.</p>'; return; }
    if (n.child && state.graph.subgraphs[n.child]) {
      // A Logic block's inside lists its Logic blocks (ends and dotted links left out).
      const sub = state.graph.subgraphs[n.child], inner = logicNode(id) ? (sub.layers?.logic?.nodes ?? []).filter(x => !['input', 'portal', 'result', 'error'].includes(x.kind)) : sub.nodes;
      box.innerHTML = `<p><strong>${esc(n.label)}</strong> has ${inner.length} inner blocks:</p><ul>${inner.map((x) => `<li>${esc(x.label)}</li>`).join('')}</ul><button data-testid="open-sub" data-open="${esc(n.child)}">Open</button>`;
    } else {
      const mappable = !logicNode(id) || n.room;
      box.innerHTML = `<p><strong>${esc(n.label)}</strong> has no inside yet.</p>${mappable ? '<button data-testid="ask-map" class="primary">Map inside</button> ' : ''}<button data-testid="create-sub">${logicNode(id) ? 'Sketch its inside' : 'Create empty'}</button>`;
    }
  }
  $('#sub').addEventListener('click', (e) => {
    const id = st().selection[0];
    const t = e.target.dataset?.testid;
    if (e.target.dataset.open) { model.enterLevel(e.target.dataset.open); fit(); return; }
    if (t === 'create-sub' && id) { act({ type: 'ensureSubgraph', nodeId: id }); model.enterLevel(`sub:${id}`); return; }
    if (t === 'ask-map' && id) {
      const n = findItem(st().graph, st().view.level, 'node', id);
      sync.requestSubgraph(id);
      ui.tab = 'chat';
      model.select([]);
      renderPanel();
    }
  });

  function render() {
    // A jump into another pipeline finishes once that pipeline has loaded.
    if (ui.pendingJump && sync.state.project?.activeId === ui.pendingJump.pipeline && sync.state.loaded && sync.state.mode === 'live') {
      const link = ui.pendingJump; ui.pendingJump = null;
      setTimeout(() => jumpTo({ node: link.node, level: link.level }), 0);
    }
    renderPipelines();
    renderCanvas();
    renderTop();
    renderPanel();
    workspace?.refresh();
    if (!ui.fitted && sync.state.loaded && svg.clientWidth > 0 && svg.clientHeight > 0) {
      ui.fitted = true;
      fit();
    }
  }

  // ---------- search ----------
  // Ctrl/Cmd+K or the search button: blocks and notes in this pipeline at once, then in every pipeline of the project.
  const finder = document.createElement('section');
  finder.className = 'canvas-search'; finder.hidden = true; finder.setAttribute('aria-label', 'Search the canvas');
  finder.innerHTML = `<div class="search-box">${icon('search')}<input type="search" data-testid="search-input" placeholder="Search blocks, descriptions, code and notes" aria-label="Search the canvas" autocomplete="off"></div><ul class="search-results" data-testid="search-results" role="listbox"></ul>`;
  root.append(finder);
  const findInput = finder.querySelector('input'), findList = finder.querySelector('ul');
  let findResults = [], findTimer = null, findSeq = 0;
  const projectIdFromUrl = () => /\/projects\/([\w-]+)/.exec(location.pathname)?.[1];
  function showResults(query) {
    findList.innerHTML = findResults.length ? findResults.map((r, i) => `<li role="option" data-index="${i}" tabindex="-1" aria-selected="${i === 0}"><strong>${esc(r.label)}</strong><small>${esc([r.kind === 'note' ? 'Note' : null, r.pipelineTitle, r.level === ROOT ? null : 'inside ' + (findItem(st().graph, levelPath(st().graph, r.level).at(-2) ?? ROOT, 'node', r.level.slice(4))?.label ?? r.level)].filter(Boolean).join(' · '))}</small>${r.snippet ? `<span>${esc(clip(r.snippet, 90))}</span>` : ''}</li>`).join('')
      : query.trim() ? '<li class="search-empty">Nothing found</li>' : '';
  }
  function runSearch() {
    const query = findInput.value, seq = ++findSeq, active = sync.state.project?.activeId ?? 'main';
    const title = sync.state.project?.pipelines?.find(p => p.id === active)?.title;
    findResults = searchCanvas(searchItems(st().graph, { id: active, title }), query, 12);
    showResults(query);
    clearTimeout(findTimer);
    const projectId = projectIdFromUrl();
    if (!query.trim() || !projectId || sync.state.mode !== 'live') return;
    findTimer = setTimeout(async () => {
      try {
        const token = sessionStorage.getItem('vpc-backend-token');
        const r = await fetch(`/api/projects/${encodeURIComponent(projectId)}/search?q=${encodeURIComponent(query)}`, { headers: token ? { Authorization: 'Bearer ' + token } : {} });
        if (!r.ok || seq !== findSeq) return;
        const { results } = await r.json();
        const seen = new Set(findResults.map(x => `${x.pipelineId}:${x.id}`));
        findResults = [...findResults, ...results.filter(x => !seen.has(`${x.pipelineId}:${x.id}`))].sort((a, b) => b.score - a.score).slice(0, 15);
        showResults(query);
      } catch { /* Other pipelines are a bonus: this pipeline's results are already shown. */ }
    }, 160);
  }
  function openFinder() { finder.hidden = false; findInput.focus(); findInput.select(); runSearch(); }
  function closeFinder() { finder.hidden = true; findSeq++; }
  function pick(index) {
    const r = findResults[index];
    if (!r) return;
    closeFinder();
    if (r.kind === 'note') {
      if (r.pipelineId && r.pipelineId !== (sync.state.project?.activeId ?? 'main')) { flash('Open that pipeline to see the note'); sync.switchPipeline(r.pipelineId); return; }
      model.enterLevel(r.level); ui.selectionTab = 'details'; model.select([r.id]); return;
    }
    if (r.layer === 'logic') {
      if (r.pipelineId && r.pipelineId !== (sync.state.project?.activeId ?? 'main')) { flash('Open that pipeline to see the block'); sync.switchPipeline(r.pipelineId); return; }
      ui.layer = 'logic';
      jumpToLogic({ level: r.level, node: r.id });
      return;
    }
    jumpTo({ node: r.id, level: r.level, ...(r.pipelineId && r.pipelineId !== (sync.state.project?.activeId ?? 'main') ? { pipeline: r.pipelineId } : {}) });
  }
  findInput.addEventListener('input', runSearch);
  findInput.addEventListener('keydown', (e) => {
    const items = [...findList.querySelectorAll('[data-index]')], current = items.findIndex(li => li.getAttribute('aria-selected') === 'true');
    if (e.key === 'Escape') { e.preventDefault(); closeFinder(); svg.focus(); }
    if (e.key === 'Enter') { e.preventDefault(); pick(Math.max(0, current)); }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = Math.max(0, Math.min(items.length - 1, current + (e.key === 'ArrowDown' ? 1 : -1)));
      items.forEach((li, i) => li.setAttribute('aria-selected', String(i === next)));
      items[next]?.scrollIntoView({ block: 'nearest' });
    }
  });
  findList.addEventListener('click', (e) => { const li = e.target.closest('[data-index]'); if (li) pick(Number(li.dataset.index)); });
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); finder.hidden ? openFinder() : closeFinder(); }
  });
  document.addEventListener('pointerdown', (e) => { if (!finder.hidden && !finder.contains(e.target) && !e.target.closest?.('#search-toggle')) closeFinder(); });
  const searchToggle = document.createElement('button');
  searchToggle.id = 'search-toggle'; searchToggle.type = 'button'; searchToggle.className = 'workspace-action';
  searchToggle.setAttribute('aria-label', 'Search (Ctrl+K)'); searchToggle.title = 'Search (Ctrl+K)';
  searchToggle.innerHTML = icon('search');
  searchToggle.onclick = () => (finder.hidden ? openFinder() : closeFinder());

  workspace=mountCanvasWorkspace(root, model, sync, () => { ui.selectionTab='details'; renderPanel(); }, icon);
  $('#project-picker')?.before(layerSwitch);
  $('#board-menu-toggle')?.before(searchToggle);
  model.subscribe(render);
  render();
  return { refresh: () => {render();} };
}
