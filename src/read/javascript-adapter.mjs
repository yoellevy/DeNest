import acorn from './acorn.cjs';
import { stableId } from './schema.mjs';
import { parseTyped } from './typescript-tree.mjs';

const adapter = 'javascript-ast-v1';
const provenance = resolution => ({ adapter, method: 'extracted', resolution });
const range = ({loc}) => ({startLine:loc.start.line,endLine:loc.end.line});
const callable = node => ['FunctionDeclaration','FunctionExpression','ArrowFunctionExpression'].includes(node?.type);
const isClass = node => ['ClassDeclaration','ClassExpression'].includes(node?.type);
const key = node => node?.type === 'Identifier' ? node.name : null;
const controlKinds = {
  IfStatement:'branch', ConditionalExpression:'branch', SwitchStatement:'branch',
  ForStatement:'loop', ForInStatement:'loop', ForOfStatement:'loop',
  WhileStatement:'loop', DoWhileStatement:'loop', ReturnStatement:'return', AwaitExpression:'await',
};
const statusValues=new Set(['queued','running','pending','paused','succeeded','failed','completed','cancelled',
  'needs_index','needs_evidence','waiting_user','ready']);
// A snake_case name passed as the first argument, such as a tool, event or job name. Only lowercase words
// separated by underscores are kept, so the index never carries keys, tokens or other free-form text.
const handoffName = node => node?.type==='Literal' && typeof node.value==='string' &&
  node.value.length<=64 && /^[a-z]+(?:_[a-z]+){1,5}$/.test(node.value) ? node.value : null;

function visit(node, enter, owner) {
  const next = enter(node, owner);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) {
      for (const child of value) if (child?.type) visit(child, enter, next);
    } else if (value?.type) visit(value, enter, next);
  }
}

function bindingNames(pattern, names) {
  if (!pattern) return;
  switch (pattern.type) {
    case 'Identifier': names.add(pattern.name); break;
    case 'AssignmentPattern': bindingNames(pattern.left,names); break;
    case 'RestElement': bindingNames(pattern.argument,names); break;
    case 'ArrayPattern': for (const item of pattern.elements) bindingNames(item,names); break;
    case 'ObjectPattern': for (const item of pattern.properties) bindingNames(item.type==='RestElement'?item:item.value,names); break;
  }
}

// The variables a pattern makes, as nodes: their TypeScript annotation says what they are.
function boundNodes(pattern) {
  switch (pattern?.type) {
    case 'Identifier': return [pattern];
    case 'AssignmentPattern': return boundNodes(pattern.left);
    case 'ArrayPattern': return pattern.elements.flatMap(boundNodes);
    case 'ObjectPattern': return pattern.properties.flatMap(item => boundNodes(item.value));
    default: return [];
  }
}
// Types that rebuild a project type: they do not say that a value comes from outside.
const rebuiltTypes = new Set(['Partial','Required','Pick','Omit','Record','ReturnType','Awaited','InstanceType','Extract','Exclude','Parameters','ThisType','NonNullable','Readonly','Promise']);
// Calls whose result is always the browser's own object.
const browserResult = /(?:^|\.)(?:getContext|createElement|createElementNS|getElementById|querySelector|closest|matchMedia|getBoundingClientRect)$/;

function memberParts(node) {
  if (node?.type === 'Identifier') return [node.name];
  if (node?.type === 'ThisExpression') return ['this'];
  if (node?.type === 'Super') return ['super'];
  if (node?.type !== 'MemberExpression' || node.computed || !key(node.property)) return [];
  const owner = memberParts(node.object);
  return owner.length ? [...owner,node.property.name] : [];
}

function writtenMember(node) {
  if(node?.type==='Identifier')return node.name;
  if(node?.type==='ThisExpression')return 'this';
  if(node?.type!=='MemberExpression')return '';
  const owner=writtenMember(node.object);
  if(!owner)return '';
  if(!node.computed)return key(node.property)?owner+'.'+node.property.name:'';
  const property=node.property.type==='BinaryExpression'&&node.property.operator==='+'?node.property.right:node.property;
  const parts=property.type==='TemplateLiteral'?property.quasis.map(part=>part.value.raw):[];
  const tokens=parts.filter(part=>/^[A-Za-z_][\w/-]{0,40}$/.test(part)).map(part=>part.replace(/\/$/,''));
  return tokens.length?owner+'.'+tokens.join('.') : owner+'[]';
}

// Callee chains that pass through a call, such as db.doc(path).set, become 'db.doc().set'.
function memberChain(node) {
  if (node?.type === 'Identifier') return [node.name];
  if (node?.type === 'ThisExpression') return ['this'];
  if (node?.type === 'MemberExpression' && !node.computed && key(node.property)) {
    const owner = memberChain(node.object);
    return owner.length ? [...owner,node.property.name] : [];
  }
  if (node?.type === 'CallExpression') {
    const callee = memberChain(node.callee);
    return callee.length ? [...callee.slice(0,-1),callee.at(-1)+'()'] : [];
  }
  return [];
}

// Only path-like literals are kept: '/api/projects/*/state'. Template parts become '*'. Other text never leaves.
const pathLike = value => typeof value === 'string' && value.length <= 200 && /^\/[\w\-./*:()|]*$/.test(value) && /[A-Za-z]/.test(value) ? value : null;
function urlOf(node) {
  if (node?.type === 'Literal') return pathLike(typeof node.value === 'string' ? node.value.split('?')[0] : null);
  if (node?.type === 'TemplateLiteral') {
    const text = node.quasis.map(part => part.value.cooked ?? '').join('*').split('?')[0];
    return pathLike(text.replace(/\*+/g,'*'));
  }
  return null;
}
// A route regular expression such as /^\/api\/projects\/([\w-]+)\/(state|actions)$/ becomes '/api/projects/*/(state|actions)'.
function routeFromRegex(source) {
  const text = source.replace(/^\^/,'').replace(/\$$/,'').replace(/\\\//g,'/')
    .replace(/\((?:\?:)?(?:\[[^\]]*\]|\\[wd]|\.)[+*]?\)/g,'*').replace(/(?:\[[^\]]*\]|\\[wd]|\.)[+*]/g,'*').replace(/\(\?:([\w|-]+)\)/g,'($1)');
  return pathLike(text);
}
const pathMember = node => /(?:^|\.)(?:pathname|path|url)$/.test(memberParts(node).join('.'));
const httpVerbs = new Set(['get','post','put','patch','delete','all','use']);
function paramName(param) {
  if (param?.type === 'Identifier') return param.name;
  if (param?.type === 'AssignmentPattern') return paramName(param.left);
  if (param?.type === 'RestElement') return '...'+paramName(param.argument);
  if (param?.type === 'ObjectPattern') return '{'+param.properties.map(item=>item.type==='RestElement'?'...':key(item.key)??'?').join('|')+'}';
  return '?';
}

// The shape of each function: its calls in the order they run, with branches, loops, returns, error paths, work that
// runs at the same time (Promise.all) and work scheduled for later (timers, events, requestAnimationFrame, .then).
// A callback passed to a call runs inside that call (write(() => …)); one passed to forEach/map runs once per item.
// Returns inside callbacks end the callback, not the function. Names only.
const laterCall = /^(?:requestAnimationFrame|setTimeout|setInterval|setImmediate|queueMicrotask|.*\.addEventListener|.*\.then|.*\.catch|.*\.finally|.*\.on|.*\.once)$/;
const eachCall = /\.(?:forEach|map|filter|some|every|reduce|reduceRight|flatMap|find|findIndex|findLast|sort)$/;
function shapeNames(expr) {
  const found = [];
  const walk = node => {
    if (!node || typeof node !== 'object' || callable(node)) return;
    // Values only: in items.filter(x).map(y) the loop is over items, not over the method names.
    if (node.type === 'CallExpression') { if (node.callee.type === 'MemberExpression') walk(node.callee.object); node.arguments.forEach(walk); return; }
    if (node.type === 'Identifier' || node.type === 'MemberExpression') {
      const name = memberParts(node).join('.');
      if (name && name !== 'this') {
        if (!found.some(item => item === name || item.startsWith(name + '.'))) {
          for (let i = found.length - 1; i >= 0; i--) if (name.startsWith(found[i] + '.')) found.splice(i, 1);
          found.push(name);
        }
        return;
      }
    }
    for (const value of Object.values(node)) Array.isArray(value) ? value.forEach(walk) : value?.type && walk(value);
  };
  walk(expr);
  return found.slice(0, 3);
}
// What a branch checks, in names and short numbers, as the Python reader records it. Never a text, except a plain
// lowercase key compared with a field.
function checkOf(test) {
  if (!test) return null;
  const name = node => ['Identifier', 'MemberExpression'].includes(node?.type) && node.name !== 'undefined' ? memberParts(node).join('.') || null : null;
  const operand = node => node?.type === 'Literal' && typeof node.value === 'number' && String(node.value).length <= 8 ? String(node.value) : name(node);
  if (test.type === 'AwaitExpression') return checkOf(test.argument);
  if (test.type === 'UnaryExpression' && test.operator === '!') { const inner = checkOf(test.argument); return inner ? ['not', inner] : null; }
  if (test.type === 'LogicalExpression' && test.operator !== '??') { const parts = [checkOf(test.left), checkOf(test.right)]; return parts.some(Boolean) ? [test.operator === '&&' ? 'and' : 'or', ...parts] : null; }
  if (test.type === 'BinaryExpression') {
    const same = ['==', '==='].includes(test.operator), other = ['!=', '!=='].includes(test.operator), left = operand(test.left), right = operand(test.right);
    if (same || other) {
      const empty = node => (node.type === 'Literal' && node.value === null && !node.regex) || (node.type === 'Identifier' && node.name === 'undefined');
      const found = left && empty(test.right) ? ['none', left] : test.left.type === 'MemberExpression' && left && test.right.type === 'Literal' && /^[a-z][a-z0-9_]{0,39}$/.test(String(test.right.value)) && typeof test.right.value === 'string' ? ['eq', left, [test.right.value]] : null;
      if (found) return other ? ['not', found] : found;
      return left && right ? ['cmp', left, same ? '=' : '!=', right] : null;
    }
    return ['<', '<=', '>', '>='].includes(test.operator) && left && right ? ['cmp', left, test.operator, right] : null;
  }
  if (test.type === 'CallExpression') { const called = memberChain(test.callee).join('.'); return called && !called.includes('()') ? ['call', called] : null; }
  const found = name(test);
  return found ? ['on', found] : null;
}
// Data: for each call, the names it reads and writes (locals, this.field, a local's field). Names only.
// '@ID' is the result of call ID used by another call or step; '~x' means the call changes x in place.
const skipKeys = new Set(['type', 'start', 'end', 'loc', 'range']);
const children = node => Object.entries(node).filter(([k]) => !skipKeys.has(k)).flatMap(([, v]) => Array.isArray(v) ? v.filter(x => x?.type) : v?.type ? [v] : []);
function patternNames(pattern, found = []) {
  if (!pattern) return found;
  if (pattern.type === 'Identifier') { if (!found.includes(pattern.name)) found.push(pattern.name); }
  else if (pattern.type === 'ObjectPattern') pattern.properties.forEach(p => patternNames(p.type === 'RestElement' ? p.argument : p.value, found));
  else if (pattern.type === 'ArrayPattern') pattern.elements.forEach(e => patternNames(e, found));
  else if (pattern.type === 'AssignmentPattern') patternNames(pattern.left, found);
  else if (pattern.type === 'RestElement') patternNames(pattern.argument, found);
  return found;
}
function dataFlow(fnNode, callRel) {
  const locals = new Set();
  const collect = node => {
    if (callable(node)) node.params.forEach(p => patternNames(p).forEach(n => locals.add(n)));
    if (node.type === 'VariableDeclarator') patternNames(node.id).forEach(n => locals.add(n));
    if (node.type === 'FunctionDeclaration' && node !== fnNode && node.id) locals.add(node.id.name);
    if (node.type === 'CatchClause' && node.param) patternNames(node.param).forEach(n => locals.add(n));
    children(node).forEach(collect);
  };
  collect(fnNode);
  const dname = node => {
    if (node?.type === 'Identifier') return locals.has(node.name) ? node.name : null;
    if (node?.type === 'MemberExpression') {
      let base = node; const parts = [];
      while (base.type === 'MemberExpression') { parts.push(!base.computed ? key(base.property) : base.property.type === 'Literal' && typeof base.property.value === 'string' && /^[a-z][a-z0-9_]{0,39}$/i.test(base.property.value) ? base.property.value : null); base = base.object; }
      const first = parts.at(-1);
      if (base.type === 'ThisExpression') return first ? 'this.' + first : null;
      if (base.type === 'Identifier' && locals.has(base.name)) return first ? base.name + '.' + first : base.name;
    }
    return null;
  };
  const direct = (node, names, calls) => {
    if (!node || callable(node)) return;
    if ((node.type === 'CallExpression' || node.type === 'NewExpression') && callRel.get(node)) { if (!calls.includes(callRel.get(node))) calls.push(callRel.get(node)); return; }
    if (node.type === 'Identifier' || node.type === 'MemberExpression') {
      const name = dname(node);
      if (name) { if (!names.includes(name)) names.push(name); if (node.type === 'MemberExpression' && node.computed) direct(node.property, names, calls); return; }
      if (node.type === 'MemberExpression') { direct(node.object, names, calls); if (node.computed) direct(node.property, names, calls); }
      return;
    }
    if (node.type === 'Property') { if (node.computed) direct(node.key, names, calls); direct(node.value, names, calls); return; }
    children(node).forEach(child => direct(child, names, calls));
  };
  const readsOf = node => { const names = [], calls = []; direct(node, names, calls); return [...names, ...calls.map(c => '@' + c)].slice(0, 10); };
  const io = new Map();
  const visit = node => {
    if ((node.type === 'CallExpression' || node.type === 'NewExpression') && callRel.get(node)) {
      const names = [], calls = [];
      for (const arg of node.arguments) direct(arg, names, calls);
      if (node.callee.type === 'MemberExpression') direct(node.callee.object, names, calls);
      io.set(callRel.get(node), [[...names, ...calls.map(c => '@' + c)].slice(0, 10), ['@' + callRel.get(node)]]);
    }
    children(node).forEach(visit);
  };
  visit(fnNode.body);
  const unwrap = node => node?.type === 'AwaitExpression' ? node.argument : node;
  const theCall = node => { node = unwrap(node); return (node?.type === 'CallExpression' || node?.type === 'NewExpression') ? callRel.get(node) ?? null : null; };
  const writesInto = (value, writes) => {
    if (!value || !writes.length) return [];
    // Promise.all is drawn as work that runs together, so its results come from the calls inside it.
    const call = theCall(value), all = /^Promise\.all(?:Settled)?$/.test(memberChain(unwrap(value).callee ?? {}).join('.'));
    if (call && io.has(call) && !all) { io.get(call)[1] = writes.slice(0, 6); return []; }
    const reads = all ? readsOf(unwrap(value).arguments[0]) : readsOf(value);
    // Kept even when it reads nothing (items = []): the name is made here, from a plain value.
    return [['op', reads, writes.slice(0, 6)]];
  };
  const targets = node => node?.type === 'Identifier' || node?.type?.endsWith('Pattern') ? patternNames(node).filter(n => locals.has(n)) : [dname(node)].filter(Boolean);
  // What a statement writes, and the math steps between calls.
  const data = node => {
    if (node.type === 'VariableDeclaration') return node.declarations.flatMap(d => writesInto(d.init, targets(d.id)));
    if (node.type !== 'ExpressionStatement') return [];
    const e = node.expression;
    if (e.type === 'AssignmentExpression') {
      const w = targets(e.left);
      if (e.operator === '=') return writesInto(e.right, w);
      return w.length ? [['op', [...w, ...readsOf(e.right)].slice(0, 10), w]] : [];
    }
    const call = theCall(e);
    if (call && io.has(call)) {
      const callee = unwrap(e).callee, changed = callee.type === 'MemberExpression' ? dname(callee.object) : null;
      io.get(call)[1] = changed ? ['~' + changed] : [];
    }
    return [];
  };
  const forEach = node => writesInto(node.right, targets(node.left.type === 'VariableDeclaration' ? node.left.declarations[0].id : node.left));
  const withIo = items => items.flatMap(item => {
    if (typeof item === 'string') return io.has(item) ? [item, ['io', item, ...io.get(item)]] : [item];
    switch (item[0]) {
      case 'if': return [['if', item[1], item[2].map(withIo), ...item.slice(3)]];
      case 'loop': return [['loop', item[1], item[2], withIo(item[3]), ...item.slice(4)]];
      case 'try': return [['try', withIo(item[1]), item[2].map(withIo)]];
      case 'par': return [['par', withIo(item[1])]];
      case 'cb': return [['cb', item[1], withIo(item[2])], ...(io.has(item[1]) ? [['io', item[1], ...io.get(item[1])]] : [])];
      default: return [item];
    }
  });
  return { data, forEach, readsOf, withIo };
}
function functionShapes(symbols, callRel) {
  let flow = null;
  const expr = (node, inCallback) => {
    const items = [];
    const visit = current => {
      if (!current || typeof current !== 'object' || callable(current)) return;
      if (current.type === 'ConditionalExpression' || (current.type === 'LogicalExpression' && current.operator !== '??')) {
        const head = expr(current.test ?? current.left, inCallback);
        const arms = current.type === 'ConditionalExpression' ? [expr(current.consequent, inCallback), expr(current.alternate, inCallback)] : [expr(current.right, inCallback), []];
        items.push(...head);
        if (arms.some(arm => arm.length)) {
          // a || b runs b when a does not hold.
          const check = checkOf(current.test ?? current.left);
          items.push(['if', shapeNames(current.test ?? current.left), arms, ['if', 'else'], [current.operator === '||' && check ? ['not', check] : check, null]]);
        }
        return;
      }
      if (current.type === 'CallExpression' || current.type === 'NewExpression') {
        const name = memberChain(current.callee).join('.'), callbacks = current.arguments.filter(callable);
        if (name === 'Promise.all' || name === 'Promise.allSettled') {
          const together = (current.arguments[0]?.elements ?? []).flatMap(item => expr(item, inCallback));
          if (together.length) items.push(['par', together]);
          return;
        }
        if (current.callee.type === 'MemberExpression') visit(current.callee.object);
        if (laterCall.test(name)) {
          const handler = current.arguments.find(item => item.type === 'Identifier' || item.type === 'MemberExpression');
          items.push(['later', name.split('.').at(-1), handler ? memberParts(handler).join('.') || null : null]);
          return;
        }
        for (const argument of current.arguments) if (!callable(argument)) visit(argument);
        const id = callRel.get(current);
        if (eachCall.test(name) && callbacks.length) {
          const body = callbacks.flatMap(fn => fnBody(fn));
          if (body.length) items.push(['loop', 'each', [memberChain(current.callee).slice(0, -1).join('.')].filter(Boolean), body]);
          return;
        }
        if (callbacks.length) { const body = callbacks.flatMap(fn => fnBody(fn)); items.push(id ? ['cb', id, body] : ['cb', -1, body]); return; }
        if (id) items.push(id);
        return;
      }
      // onClick={save}: runs when the user acts, not while the component draws.
      if (current.handler && (callable(current.value) || memberParts(current.value).length)) { items.push(['later', current.handler, memberParts(current.value).join('.') || null]); return; }
      for (const value of Object.values(current)) Array.isArray(value) ? value.forEach(visit) : value?.type && visit(value);
    };
    visit(node);
    return items;
  };
  const fnBody = fn => fn.body.type === 'BlockStatement' ? block(fn.body.body, true) : expr(fn.body, true);
  const block = (list, inCallback) => list.flatMap(item => statement(item, inCallback));
  const statement = (node, inCallback) => [...plainStatement(node, inCallback), ...flow.data(node)];
  const plainStatement = (node, inCallback) => {
    switch (node.type) {
      case 'IfStatement': {
        const head = [], arms = [], labels = [], names = [], checks = [];
        let cursor = node, first = true;
        while (cursor?.type === 'IfStatement') {
          head.push(...expr(cursor.test, inCallback));
          names.push(...shapeNames(cursor.test).filter(name => !names.includes(name)));
          arms.push(cursor.consequent.type === 'BlockStatement' ? block(cursor.consequent.body, inCallback) : statement(cursor.consequent, inCallback));
          labels.push(first ? 'if' : 'elif'); checks.push(checkOf(cursor.test)); first = false;
          cursor = cursor.alternate;
        }
        arms.push(cursor ? statement(cursor, inCallback) : []); labels.push('else');
        return [...head, ...(arms.some(arm => arm.length) ? [['if', names.slice(0, 3), arms, labels, [...checks, null]]] : [])];
      }
      case 'SwitchStatement': {
        const arms = node.cases.map(item => block(item.consequent, inCallback));
        return [...expr(node.discriminant, inCallback), ...(arms.some(arm => arm.length) ? [['if', shapeNames(node.discriminant), arms, node.cases.map(() => 'case')]] : [])];
      }
      case 'ForStatement': case 'ForOfStatement': case 'ForInStatement': case 'WhileStatement': case 'DoWhileStatement': {
        const head = node.type === 'ForOfStatement' || node.type === 'ForInStatement' ? expr(node.right, inCallback) : node.type === 'ForStatement' ? expr(node.init, inCallback) : [];
        const body = [...(node.test ? expr(node.test, inCallback) : []), ...statement(node.body, inCallback)];
        if (body.length && (node.type === 'ForOfStatement' || node.type === 'ForInStatement')) body.unshift(...flow.forEach(node));
        return [...head, ...(body.length ? [['loop', /While/.test(node.type) ? 'while' : 'for', shapeNames(node.right ?? node.test).slice(0, node.right ? 1 : 3), body, ...(/While/.test(node.type) ? [checkOf(node.test)] : [])]] : [])];
      }
      case 'TryStatement': {
        const body = block(node.block.body, inCallback), handler = node.handler ? block(node.handler.body.body, inCallback) : [];
        return [...(handler.length ? [['try', body, [handler]]] : body), ...(node.finalizer ? block(node.finalizer.body, inCallback) : [])];
      }
      case 'ReturnStatement': return [...expr(node.argument, inCallback), ...(inCallback ? [] : [node.argument ? ['ret', flow.readsOf(node.argument)] : ['ret']])];
      case 'ThrowStatement': return [...expr(node.argument, inCallback), ...(inCallback ? [] : [['raise']])];
      case 'BlockStatement': return block(node.body, inCallback);
      case 'LabeledStatement': return statement(node.body, inCallback);
      case 'FunctionDeclaration': case 'ClassDeclaration': return [];
      default: {
        // yield hands a value out and goes on: a result, given piece by piece.
        const value = node.type === 'ExpressionStatement' ? node.expression : node.type === 'VariableDeclaration' ? node.declarations[0]?.init : null;
        return [...expr(node, inCallback), ...(value?.type === 'YieldExpression' && !inCallback ? [['yield', value.argument ? flow.readsOf(value.argument) : []]] : [])];
      }
    }
  };
  const shapes = new Map();
  for (const [node, { id, kind }] of symbols) {
    if (kind === 'class' || !callable(node)) continue;
    flow = dataFlow(node, callRel);
    const inline = node.body.type === 'BlockStatement' ? null : expr(node.body, false);
    const shape = inline ? (inline.length ? [...inline, ['ret', flow.readsOf(node.body)]] : []) : block(node.body.body, false);
    if (shape.length) shapes.set(id, flow.withIo(shape));
  }
  return shapes;
}

export class JavaScriptAdapter {
  id = adapter;
  supports(path) { return /\.(?:[cm]?[jt]s|[jt]sx)$/i.test(path); }

  extract({text,artifactId,path,resolve}) {
    const options = {ecmaVersion:'latest',locations:true,allowHashBang:true};
    let tree,typedSource=!/\.[cm]?js$/i.test(path);
    if (typedSource) tree=parseTyped(text,path);
    else try { tree = acorn.parse(text,{...options,sourceType:'module'}); }
    catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      // Not a module: an older script, or JSX in a .js file.
      try { tree = acorn.parse(text,{...options,sourceType:'script'}); }
      catch { typedSource=true; tree=parseTyped(text,path); }
    }
    const entities=[],relations=[],symbols=new Map(),callRel=new Map(),occurrences=new Map(),imports=new Map(),bindings=new Map();
    const topFunctions=new Set(),topClasses=new Set(),writes=new Set(),paramsOf=new Map(),routeVars=new Map();
    let dynamicScope=false;
    // Per scope: names declared as plain variables or parameters, and names bound any other way (destructured, imported, required).
    const plainIn=new Map(),otherIn=new Map();
    const bind=(table,scope,name)=>{ if(!table.has(scope))table.set(scope,new Set()); table.get(scope).add(name); };
    const loaded=init=>{
      const value=init?.type==='AwaitExpression'?init.argument:init;
      return value?.type==='ImportExpression'||value?.type==='CallExpression'&&key(value.callee)==='require';
    };
    for (const statement of tree.body) {
      const declaration=statement.type.startsWith('Export')?statement.declaration:statement;
      if (declaration?.type==='FunctionDeclaration' && declaration.id) topFunctions.add(declaration.id.name);
      if (declaration?.type==='ClassDeclaration' && declaration.id) topClasses.add(declaration.id.name);
      if (declaration?.type==='VariableDeclaration' && declaration.kind==='const') {
        for (const item of declaration.declarations) if (key(item.id)&&callable(item.init)) topFunctions.add(item.id.name);
      }
    }
    const addRelation = (kind,from,node,{targetName,to,extra}={}) => {
      if (targetName && targetName.length > 300) return;
      relations.push({id:stableId(artifactId,kind,relations.length),kind,from,
        ...(targetName?{targetName}:{}),...(to?{to}:{}),...(extra!==undefined?{extra:String(extra).slice(0,300)}:{}),
        range:range(node),provenance:provenance(to?'resolved':'unresolved')});
    };
    const addSymbol = (node,name,kind,parentId) => {
      name = name.slice(0,240);
      const key = JSON.stringify([parentId,kind,name]), ordinal = occurrences.get(key) ?? 0;
      occurrences.set(key,ordinal+1);
      const id=stableId(key,ordinal);
      entities.push({id,kind,name,artifactId,parentId,range:range(node),tags:[],provenance:provenance('resolved')});
      symbols.set(node,{id,kind});
      return id;
    };

    // A project file as written from here ('./store'), also when imported through an alias ('@/store'). Libraries: null.
    const libraries=new Map(), receivers=new Set();
    const localPath = specifier => {
      let path=/^\.\.?(?:\/|$)/.test(specifier)?specifier.split('?')[0]:resolve?.(specifier);
      // A folder above or this one ('..', '../..', '.'): its index file.
      if (path&&/^(?:\.\.?\/)*\.\.?\/?$/.test(path)) path=path.replace(/\/$/,'')+'/index';
      return path&&/^\.\.?\/[\w./@()[\]$~+-]+$/.test(path)?path:null;
    };
    for (const statement of tree.body) {
      if (statement.type !== 'ImportDeclaration') continue;
      const path=localPath(statement.source.value);
      if (!path) { for (const specifier of statement.specifiers) libraries.set(specifier.local.name,specifier); continue; }
      for (const specifier of statement.specifiers) {
        const imported=specifier.type==='ImportDefaultSpecifier'?'default':
          specifier.type==='ImportNamespaceSpecifier'?'*':key(specifier.imported);
        if (!imported) continue;
        imports.set(specifier.local.name,{path,imported});
        addRelation('imports',artifactId,specifier,{targetName:path+'#'+imported});
      }
    }

    // A shadow anywhere suppresses a binding hint, even outside that scope.
    visit(tree,node=>{
      const names=new Set();
      if (node.type==='VariableDeclarator' || isClass(node) || node.type==='FunctionDeclaration') bindingNames(node.id,names);
      if (callable(node)) {
        if (node.type==='FunctionExpression') bindingNames(node.id,names);
        for (const param of node.params) bindingNames(param,names);
      }
      if (node.type==='CatchClause') bindingNames(node.param,names);
      if (node.type==='AssignmentExpression') bindingNames(node.left,writes);
      if (node.type==='UpdateExpression') bindingNames(node.argument,writes);
      if (node.type==='ForInStatement'||node.type==='ForOfStatement') bindingNames(node.left,writes);
      if (node.type==='WithStatement'||node.type==='CallExpression'&&key(node.callee)==='eval') dynamicScope=true;
      for (const name of names) bindings.set(name,(bindings.get(name)??0)+1);
    });

    // A name as other files and this file refer to it: an import becomes 'path#name', a top-level declaration '#name'.
    const encode = name => {
      const binding=!bindings.has(name)||bindings.get(name)===1?imports.get(name):null;
      if (binding && binding.imported!=='*') return binding.path+'#'+binding.imported;
      if (topFunctions.has(name)||topClasses.has(name)) return '#'+name;
      return name;
    };
    // What a value is, without its text: a new instance, a parameter, another variable, this, or a call result.
    const spec = (value,ownerId) => {
      if (value?.type==='NewExpression') return key(value.callee)?'new:'+encode(value.callee.name):'new:?';
      if (value?.type==='Identifier') return (paramsOf.get(ownerId)??[]).includes(value.name)?'param:'+value.name:'var:'+value.name;
      if (value?.type==='ThisExpression') return 'this';
      if (value?.type==='MemberExpression') { const parts=memberParts(value); return parts.length?'member:'+parts.join('.'):'?'; }
      if (value?.type==='CallExpression') { const parts=memberParts(value.callee); return parts.length?'call:'+parts.join('.'):'?'; }
      if (value?.type==='ObjectExpression') return '{'+value.properties.filter(item=>item.type==='Property'&&!item.computed&&key(item.key))
        .map(item=>[key(item.key),spec(item.value,ownerId)]).filter(([,value])=>value!=='?'&&value!=='{}').map(([name,value])=>name+'='+value).join('|')+'}';
      return '?';
    };
    // Only these value kinds help the server tell types apart; others are left out to keep facts small.
    const typed = value => /^(?:new:|param:|var:|member:)/.test(value) || value==='this';
    // The project class a TypeScript annotation names; library types say nothing the map can follow.
    const declared = node => { const name=node?.declared?encode(node.declared):''; return name.includes('#')?'new:'+name:null; };
    // A value of a browser or library type: its methods are never this project's, whatever they are called.
    const outside = node => {
      const root=node?.declared?.split('.')[0];
      return !!root&&(node.declared.includes('.')?libraries.has(root):!imports.has(root)&&!topClasses.has(root)&&!tree.typeNames?.has(root)&&!rebuiltTypes.has(root));
    };
    const awaited = node => node?.type==='AwaitExpression'?node.argument:node;
    const entered = (node,id,kind,owner) => {
      if (callable(node)) {
        const params=node.params.map(paramName);
        paramsOf.set(id,params);
        for (const param of node.params) {
          const value=param.type==='AssignmentPattern'?param.left:param, type=declared(value);
          if (value.type==='Identifier') { if (type||outside(value)) addRelation('typed',id,param,{targetName:value.name,extra:type??'outside'}); }
          // Component properties, function Page({app}: Props): each is a variable of the function.
          else for (const item of boundNodes(value)) {
            if (declared(item)) addRelation('assign',id,param,{targetName:item.name,extra:declared(item)});
            else if (outside(item)) addRelation('typed',id,param,{targetName:item.name,extra:'outside'});
          }
          if (param.type==='Identifier') bind(plainIn,id,param.name);
          // A component's properties ({onSave}) come from its parent, never from a same-named function elsewhere.
          else { const names=new Set(); bindingNames(param,names); for (const name of names) bind(typedSource?plainIn:otherIn,id,name); }
        }
        // Parameter names let the server follow a value from a call site into the function that receives it.
        if (params.length) addRelation('params',id,node,{targetName:params.join(',')});
        if (declared(node)) addRelation('returns',id,node,{targetName:declared(node)});
      }
      if (kind==='class' && node.superClass) {
        const parts=memberParts(node.superClass);
        if (parts.length) addRelation('extends',id,node.superClass,{targetName:parts.length===1?encode(parts[0]):parts.join('.')});
      }
    };

    visit(tree,(node,owner)=>{
      if ((callable(node)||isClass(node)) && !symbols.has(node)) {
        const kind=isClass(node)?'class':'function';
        const id=addSymbol(node,key(node.id)??(kind==='class'?'<anonymous class>':'<anonymous>'),kind,owner.id);
        entered(node,id,kind,owner);
        return {id,classId:kind==='class'?id:null};
      }
      if (node.type==='VariableDeclarator' && key(node.id) && (callable(node.init)||isClass(node.init))) {
        const kind=isClass(node.init)?'class':'function';
        addSymbol(node.init,node.id.name,kind,owner.id);
      }
      if ((node.type==='MethodDefinition'||node.type==='Property'||node.type==='PropertyDefinition') &&
          !node.computed && key(node.key) && callable(node.value)) {
        addSymbol(node.value,node.key.name,node.type==='Property'?'function':'method',owner.id);
      }
      // onClick={save}: the component hands this function over, to run when the user acts.
      if (node.type==='Property' && node.handler) {
        const to=symbols.get(node.value)?.id, name=memberParts(node.value);
        if (to||name.length) addRelation('passes',owner.id,node,{...(to?{to}:{targetName:name.length===1?encode(name[0]):name.join('.')}),extra:node.handler});
      }
      // A function stored on a member, such as button.onclick = () => …, is named after that member.
      if (node.type==='AssignmentExpression' && callable(node.right) && !symbols.has(node.right)) {
        const chain=memberChain(node.left);
        if (chain.length) addSymbol(node.right,chain.at(-1).replace(/\(\)$/,''),'function',owner.id);
      }
      // Where an object keeps its collaborators: this.store = new Store(), this.pipeline = pipelineService.
      if (node.type==='AssignmentExpression' && node.operator==='=') {
        const parts=memberParts(node.left);
        if (parts.length===2 && parts[0]==='this' && !callable(node.right)) addRelation('assign',owner.id,node,{targetName:'this.'+parts[1],extra:spec(node.right,owner.id)});
        // A collaborator set from outside: pipeline.engine = this.
        else if (parts.length===2 && !callable(node.right)) {
          const value=spec(node.right,owner.id);
          if (typed(value)) addRelation('assign',owner.id,node,{targetName:parts.join('.'),extra:value});
        }
      }
      if (node.type==='PropertyDefinition' && !node.computed && key(node.key) && declared(node)) addRelation('assign',owner.id,node,{targetName:'this.'+node.key.name,extra:declared(node)});
      if (node.type==='PropertyDefinition' && !node.computed && key(node.key) && node.value && !callable(node.value)) {
        addRelation('assign',owner.id,node,{targetName:'this.'+node.key.name,extra:spec(node.value,owner.id)});
      }
      if (node.type==='VariableDeclarator') {
        // const [items,setItems]=useState(): made by React, so plain variables too.
        if ((node.id.type==='Identifier'||typedSource&&node.id.type==='ArrayPattern')&&!loaded(node.init)) { const names=new Set(); bindingNames(node.id,names); for (const name of names) bind(plainIn,owner.id,name); }
        else { const names=new Set(); bindingNames(node.id,names); for (const name of names) bind(otherIn,owner.id,name); }
      }
      if (node.type==='VariableDeclarator' && key(node.id) && ['NewExpression','ObjectExpression'].includes(node.init?.type)) {
        const value=spec(node.init,owner.id);
        if (value!=='{}') addRelation('assign',owner.id,node,{targetName:node.id.name,extra:value});
      } else if (typedSource && node.type==='VariableDeclarator' && key(node.id)) {
        // What a variable holds: the class its annotation names, or what a project function gives back.
        const type=declared(node.id), parts=awaited(node.init)?.type==='CallExpression'?memberParts(awaited(node.init).callee):[];
        const from=parts.length===1&&encode(parts[0]).includes('#')?encode(parts[0]):parts[0]==='this'?parts.join('.'):null;
        if (type||from) addRelation('assign',owner.id,node,{targetName:node.id.name,extra:type??'call:'+from});
        else if (outside(node.id)||browserResult.test(parts.join('.'))) addRelation('typed',owner.id,node,{targetName:node.id.name,extra:'outside'});
      }
      if (node.type==='NewExpression' && key(node.callee)) {
        addRelation('new',owner.id,node.callee,{targetName:encode(node.callee.name),extra:node.arguments.map(item=>spec(item,owner.id)).join(',')});
        callRel.set(node,relations.at(-1).id);
      }
      // Server routes: if(url.pathname==='/health'), if(/^\/api\/x$/.test(url.pathname)), or a match kept in a variable.
      if (node.type==='VariableDeclarator' && key(node.id) && node.init?.type==='CallExpression' &&
          node.init.callee.type==='MemberExpression' && node.init.callee.object.regex && ['exec','test','match'].includes(key(node.init.callee.property)) &&
          pathMember(node.init.arguments[0])) {
        const pattern=routeFromRegex(node.init.callee.object.regex.pattern);
        if (pattern) routeVars.set(owner.id+':'+node.id.name,pattern);
      }
      if (node.type==='VariableDeclarator' && key(node.id) && ['BinaryExpression','LogicalExpression'].includes(node.init?.type)) {
        let pattern=null;
        visit(node.init,part=>{
          if (part.type==='BinaryExpression' && ['===','=='].includes(part.operator)) {
            const [member,value]=part.left.type==='Literal'?[part.right,part.left]:[part.left,part.right];
            if (pathMember(member)) pattern??=pathLike(value.value);
          }
          return part;
        },null);
        if (pattern) routeVars.set(owner.id+':'+node.id.name,pattern);
      }
      if (node.type==='IfStatement') {
        let pattern=null,method=null;
        visit(node.test,part=>{
          if (part.type==='BinaryExpression' && ['===','=='].includes(part.operator)) {
            const [member,value]=part.left.type==='Literal'?[part.right,part.left]:[part.left,part.right];
            if (pathMember(member)) pattern??=pathLike(value.value);
            if (/(?:^|\.)method$/.test(memberParts(member).join('.')) && /^[A-Z]{3,7}$/.test(value.value??'')) method??=value.value;
          }
          if (part.type==='CallExpression' && part.callee.type==='MemberExpression' && part.callee.object.regex && pathMember(part.arguments[0])) {
            pattern??=routeFromRegex(part.callee.object.regex.pattern);
          }
          if (part.type==='Identifier' && routeVars.has(owner.id+':'+part.name)) pattern??=routeVars.get(owner.id+':'+part.name);
          return part;
        },null);
        if (pattern) addRelation('route',owner.id,node.consequent,{targetName:(method?method+' ':'')+pattern});
      }
      const symbol=symbols.get(node);
      if (symbol) {
        const {id,kind}=symbol;
        if (!paramsOf.has(id)) entered(node,id,kind,owner);
        return {id,classId:kind==='class'?id:kind==='method'?owner.classId:null};
      }
      const control=controlKinds[node.type];
      if(control) {
        const subject=node.test??node.discriminant??node.right??node.argument;
        const identifiers=memberParts(subject?.type==='CallExpression'?subject.callee:subject);
        const location=subject??{loc:{start:node.loc.start,end:node.loc.start}};
        const operation=addSymbol({loc:location.loc},[control,identifiers.join('.')].filter(Boolean).join(' '),'operation',owner.id);
        addRelation(control,owner.id,location,{to:operation});
      }
      if (node.type==='AssignmentExpression' && node.operator==='=' && node.right.type==='ThisExpression' && owner.classId) {
        const [receiver,property,...rest]=memberParts(node.left);
        if (receiver && receiver!=='this' && property && !rest.length) {
          addRelation('assigns_receiver',owner.classId,node,{targetName:property});
        }
      }
      if (node.type==='AssignmentExpression'&&node.left.type==='MemberExpression') {
        const member=writtenMember(node.left);
        if(member) {
          const state=/(?:^|\.)(?:status|state|phase)$/.test(member)&&statusValues.has(node.right.value)?' '+node.right.value:'';
          const operation=addSymbol(node.left,'write '+member+state,'operation',owner.id);
          addRelation('writes',owner.id,node.left,{to:operation});
        }
      }
      // A record created with a status, such as {status:'queued'}, hands work to code that checks that status.
      if (node.type==='Property'&&!node.computed&&['status','state','phase'].includes(key(node.key))&&
          node.value?.type==='Literal'&&statusValues.has(node.value.value)) {
        const operation=addSymbol(node,'write '+key(node.key)+' '+node.value.value,'operation',owner.id);
        addRelation('writes',owner.id,node,{to:operation});
      }
      if (node.type==='BinaryExpression'&&['===','==','!==','!='].includes(node.operator)) {
        const member=node.left.type==='MemberExpression'?writtenMember(node.left):'';
        if (/(?:^|\.)(?:status|state|phase)$/.test(member)&&statusValues.has(node.right.value)) {
          const operation=addSymbol(node,'check '+member+' '+node.right.value,'operation',owner.id);
          addRelation('checks',owner.id,node,{to:operation});
        }
      }
      if (node.type==='CallExpression') {
        const parts=memberParts(node.callee);
        const [first,...tail]=parts;
        if (first) receivers.add(first);
        const binding=first&&!bindings.has(first)?imports.get(first):null;
        let targetName=parts.join('.')||memberChain(node.callee).join('.')||'<dynamic call>';
        if (binding && (binding.imported!=='*'||tail.length)) {
          targetName=binding.path+'#'+(binding.imported==='*'?tail.join('.'):[binding.imported,...tail].join('.'));
        } else if (!dynamicScope&&!tail.length&&topFunctions.has(first)&&!writes.has(first)&&bindings.get(first)===1) {
          targetName='#'+first;
        }
        // What each argument is, so the server can tell the type of the parameter that receives it.
        const args=node.arguments.map(item=>callable(item)||item?.type==='ObjectExpression'?'?':spec(item,owner.id));
        addRelation('calls',owner.id,node.callee,{targetName,...(args.some(typed)?{extra:args.map(item=>typed(item)?item:'?').join(',')}:{})});
        callRel.set(node,relations.at(-1).id);
        const callbacks=[];
        for(const argument of node.arguments) {
          if(callable(argument)) {
            const callback=addSymbol(argument,'callback for '+targetName,'function',owner.id);
            addRelation('passes_callback',owner.id,node.callee,{to:callback});
            callbacks.push(callback);
          }
        }
        // call('start_logic_flow',args) sends work by name; tool('start_logic_flow',schema,handler) registers its handler.
        const name=handoffName(node.arguments[0]);
        if(name) {
          if(callbacks.length)addRelation('handles',owner.id,node.callee,{targetName:name,to:callbacks.at(-1)});
          else addRelation('sends',owner.id,node.callee,{targetName:name});
        }
        // app.get('/path',handler) registers a route; fetch('/api/x') or api('/api/x') requests one.
        const verb=node.callee.type==='MemberExpression'?key(node.callee.property):null;
        const routePath=urlOf(node.arguments[0]);
        if(verb&&httpVerbs.has(verb)&&routePath&&callbacks.length) {
          addRelation('route',owner.id,node,{targetName:(verb==='use'||verb==='all'?'':verb.toUpperCase()+' ')+routePath,to:callbacks.at(-1)});
        } else {
          const url=urlOf(node.arguments[0])??urlOf(node.arguments[1]);
          const options=node.arguments.find(item=>item?.type==='ObjectExpression');
          const methodProperty=options?.properties.find(item=>item.type==='Property'&&key(item.key)==='method');
          const method=typeof methodProperty?.value?.value==='string'&&/^[A-Z]{3,7}$/.test(methodProperty.value.value)?methodProperty.value.value:
            typeof node.arguments[0]?.value==='string'&&/^[A-Z]{3,7}$/.test(node.arguments[0].value)?node.arguments[0].value:undefined;
          if(url)addRelation('url',owner.id,node,{targetName:url,...(method?{extra:method}:{})});
        }
      }
      return owner;
    },{id:artifactId,classId:null});

    // A call to a plain variable or parameter in scope is a function kept in this file, never a same-named one elsewhere.
    const parentOf=new Map(entities.map(entity=>[entity.id,entity.parentId]));
    for(const relation of relations) {
      if(!['calls','passes'].includes(relation.kind)||!/^[A-Za-z_$][\w$]*$/.test(relation.targetName??''))continue;
      for(let scope=relation.from;scope;scope=scope===artifactId?null:parentOf.get(scope)??artifactId) {
        if(otherIn.get(scope)?.has(relation.targetName))break;
        if(plainIn.get(scope)?.has(relation.targetName)&&!(scope===artifactId&&topFunctions.has(relation.targetName))){relation.targetName='local:'+relation.targetName;break;}
      }
    }
    const reexport=(node,{path:from,imported},name)=>{ if(name)addRelation('imports',artifactId,node,{targetName:from+'#'+imported,extra:name}); };
    // Names imported from libraries, when something is called on them or through them.
    for (const [name,specifier] of libraries) if (receivers.has(name)) addRelation('typed',artifactId,specifier,{targetName:name,extra:'library'});
    const top=new Map(entities.filter(entity=>entity.parentId===artifactId).map(entity=>[entity.name,entity.id]));
    for(const relation of relations) {
      if(relation.kind!=='calls'||!relation.targetName.startsWith('#'))continue;
      const to=top.get(relation.targetName.slice(1));
      if(to)Object.assign(relation,{to,provenance:provenance('resolved')});
    }
    for (const statement of tree.body) {
      if (statement.type==='ExportDefaultDeclaration') {
        const name=key(statement.declaration), to=symbols.get(statement.declaration)?.id??top.get(name);
        if (to) addRelation('exports',artifactId,statement,{targetName:'default',to});
        else if (imports.has(name)) reexport(statement,imports.get(name),'default');
      }
      // export {Store} from './store', export * from './store': the name is here, its code is there.
      if (statement.type==='ExportAllDeclaration' || statement.type==='ExportNamedDeclaration'&&statement.source) {
        const path=localPath(statement.source.value);
        if (!path) continue;
        if (statement.type==='ExportAllDeclaration') reexport(statement,{path,imported:'*'},key(statement.exported)??'*');
        else for (const specifier of statement.specifiers) {
          if (specifier.type==='ExportNamespaceSpecifier') reexport(specifier,{path,imported:'*'},key(specifier.exported));
          else if (key(specifier.local)&&key(specifier.exported)) reexport(specifier,{path,imported:key(specifier.local)},key(specifier.exported));
        }
        continue;
      }
      if (statement.type!=='ExportNamedDeclaration') continue;
      const declaration=statement.declaration;
      const declarations=declaration?.type==='VariableDeclaration' ? declaration.declarations : declaration ? [declaration] : [];
      for (const item of declarations) {
        const name=key(item.id);
        if (top.has(name)) addRelation('exports',artifactId,item,{targetName:name,to:top.get(name)});
      }
      for (const specifier of statement.specifiers) {
        const to=top.get(key(specifier.local)), name=key(specifier.exported);
        if (to&&name) addRelation('exports',artifactId,specifier,{targetName:name,to});
        else if (name&&imports.has(key(specifier.local))) reexport(specifier,imports.get(key(specifier.local)),name);
      }
    }
    // Next.js: the place of a file is its address. app/api/jobs/[id]/route.ts answers /api/jobs/*, one function per method.
    const appRoute=/(?:^|\/)app\/(.+)\/route\.[cm]?[jt]sx?$/.exec(path), pageRoute=/(?:^|\/)pages\/(api\/.+?)(?:\/index)?\.[cm]?[jt]sx?$/.exec(path);
    const address=(appRoute??pageRoute)?.[1].split('/').filter(part=>!/^(?:\(.*\)|@.*)$/.test(part)).map(part=>/^\[.*\]$/.test(part)?'*':part).join('/');
    if (address) for (const relation of relations.filter(item=>item.kind==='exports')) {
      if (appRoute?/^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(relation.targetName):relation.targetName==='default')
        relations.push({...relation,id:stableId(artifactId,'route',relations.length),kind:'route',targetName:(appRoute?relation.targetName+' ':'')+'/'+address});
    }
    return {entities,relations,shapes:functionShapes(symbols,callRel)};
  }
}
