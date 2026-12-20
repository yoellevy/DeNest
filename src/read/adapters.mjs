import { z } from 'zod';
import { spawn, spawnSync } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { deflateSync } from 'node:zlib';
import { stableId } from './schema.mjs';
import { JavaScriptAdapter } from './javascript-adapter.mjs';

const provenance=(adapter,method='extracted',resolution='resolved')=>({adapter,method,resolution});
export class StructureAdapter {
  id='abstract';
  supports(_path){return false;}
  extract(_input){throw Error('Implement extract({path,text,artifactId}) -> {entities,relations}');}
}

// Syntax only: a hyperlink is a reference, never evidence that one skill invokes another.
export class MarkdownAdapter extends StructureAdapter {
  id='markdown-structure-v1';
  supports(path){return /\.(md|mdx|markdown)$/i.test(path);}
  extract({text,artifactId}) {
    const entities=[],relations=[],stack=[],occurrences=new Map();let fenced=false;
    const lines=text.split('\n');
    for(let i=0;i<lines.length;i++) {
      const line=lines[i];if(/^\s*(```|~~~)/.test(line)){fenced=!fenced;continue;}if(fenced)continue;
      const heading=/^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
      if(heading) {
        const depth=heading[1].length,name=heading[2].slice(0,240);
        while(stack.length&&stack.at(-1).depth>=depth){const prior=stack.pop();prior.entity.range.endLine=i;}
        const parentId=stack.at(-1)?.id??artifactId;
        const anchor=parentId+'#'+name,ordinal=occurrences.get(anchor)??0;occurrences.set(anchor,ordinal+1);
        const id=stableId(artifactId,'section',parentId,name,ordinal);
        const entity={id,kind:'section',name,artifactId,parentId,range:{startLine:i+1,endLine:i+1},tags:[],provenance:provenance(this.id)};
        entities.push(entity);
        relations.push({id:stableId(parentId,id,'contains'),kind:'contains',from:parentId,to:id,provenance:provenance(this.id)});
        stack.push({id,depth,entity});
      }
      for(const match of line.matchAll(/\[[^\]\n]*\]\(([^\s)]+)(?:\s+[^)]*)?\)/g)) {
        const target=match[1];
        // Do not upload URL queries, embedded data or external links that may contain credentials.
        if(/^[A-Za-z][\w+.-]*:|^\/\/|[?]|^\//.test(target))continue;
        relations.push({id:stableId(artifactId,'link',i+1,match.index),kind:'references',from:stack.at(-1)?.id??artifactId,targetName:target.slice(0,300),range:{startLine:i+1,endLine:i+1},provenance:provenance(this.id,'extracted','unresolved')});
      }
    }
    for(const entry of stack)entry.entity.range.endLine=lines.length;
    return {entities,relations};
  }
}

const manifestSchema=z.object({schemaVersion:z.literal(1),entities:z.array(z.object({id:z.string().min(1).max(100),kind:z.string().regex(/^[A-Za-z][\w.:-]{0,79}$/),name:z.string().min(1).max(240),parentId:z.string().optional(),tags:z.array(z.string().max(80)).max(12).default([])}).strict()).max(1000),relations:z.array(z.object({kind:z.string().regex(/^[A-Za-z][\w.:-]{0,79}$/),from:z.string(),to:z.string().optional(),targetName:z.string().max(300).optional()}).strict()).max(3000)}).strict();

// An explicit structure exchange format. Entities can be policies, stages, devices, skills, classes, etc.
export class LogicManifestAdapter extends StructureAdapter {
  id='explicit-logic-v1';
  supports(path){return path.endsWith('.logic.json');}
  extract({text,artifactId}) {
    const doc=manifestSchema.parse(JSON.parse(text)),ids=new Map(doc.entities.map(e=>[e.id,stableId(artifactId,e.id)]));
    if(ids.size!==doc.entities.length)throw Error('Duplicate manifest entity ID');
    const entities=doc.entities.map(e=>({id:ids.get(e.id),kind:e.kind,name:e.name,artifactId,parentId:e.parentId?ids.get(e.parentId):artifactId,tags:e.tags,provenance:provenance(this.id,'declared')}));
    if(doc.entities.some(e=>e.parentId&&!ids.has(e.parentId)))throw Error('Unknown declared parent');
    const relations=doc.relations.map((r,i)=>{
      if(!ids.has(r.from)||(r.to&&!ids.has(r.to))||(!r.to&&!r.targetName))throw Error('Unknown declared relationship endpoint');
      return {id:stableId(artifactId,'relationship',i),kind:r.kind,from:ids.get(r.from),...(r.to?{to:ids.get(r.to)}:{targetName:r.targetName}),provenance:provenance(this.id,'declared',r.to?'resolved':'unresolved')};
    });
    return {entities,relations};
  }
}

// Parse source as data in an isolated interpreter. Emit names, structure and locations only: never code text or
// string values. Many files go through one interpreter run.
let packed=null;
const pythonIndex=String.raw`
import ast
import json
import sys

IDENTITY = {'to', 'cuda', 'cpu', 'eval', 'train', 'half', 'float', 'double', 'bfloat16', 'contiguous', 'requires_grad_', 'detach', 'clone'}
CONTAINERS = {'ModuleList', 'Sequential', 'ModuleDict', 'list', 'tuple'}

def index(source):
    tree = ast.parse(source)
    out = {'symbols': [], 'calls': [], 'imports': [], 'assigns': [], 'params': [], 'bases': [], 'registers': [], 'returns': [], 'shapes': [],
        'holds': [], 'picks': []}
    call_index, functions = {}, []
    imported = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom):
            module = '.' * node.level + (node.module or '')
            for alias in node.names:
                if alias.name != '*':
                    target = 'py:' + module + '#' + alias.name
                    imported.setdefault(alias.asname or alias.name, []).append(target)
                    out['imports'].append([alias.asname or alias.name, target, node.lineno])
        elif isinstance(node, ast.Import):
            for alias in node.names:
                local = alias.asname or alias.name.split('.')[0]
                target = 'py:' + (alias.name if alias.asname else local)
                imported.setdefault(local, []).append(target)
                out['imports'].append([local, target, node.lineno])

    def dotted(expr):
        parts = []
        while isinstance(expr, ast.Attribute):
            parts.append(expr.attr); expr = expr.value
        if isinstance(expr, ast.Subscript):
            return dotted(expr.value) if not parts else None
        return '.'.join([expr.id, *reversed(parts)]) if isinstance(expr, ast.Name) else None

    def simple_key(expr):
        # A dictionary key that is a plain lowercase name ("psd") or a named constant (HeadType.PSD); never other text.
        if isinstance(expr, ast.Constant):
            value = expr.value
            return value if isinstance(value, str) and value.isidentifier() and value.islower() and len(value) <= 40 else None
        return dotted(expr) if isinstance(expr, ast.Attribute) and expr.attr.isupper() else None

    class Index(ast.NodeVisitor):
        owner = None
        selfname = None
        params = frozenset()

        def target(self, expr):
            parts = []
            while True:
                if isinstance(expr, ast.Attribute):
                    parts.append(expr.attr); expr = expr.value
                elif isinstance(expr, ast.Call) and parts:
                    inner = self.target(expr.func)
                    if inner is None:
                        return None
                    parts.reverse()
                    return inner + '().' + '.'.join(parts)
                elif isinstance(expr, ast.Subscript) and self.held(expr.value):
                    # An item of a list or dictionary kept on the object or in a constant: self.heads[name](x).
                    expr = expr.value
                else:
                    break
            if not isinstance(expr, ast.Name):
                return None
            parts.append(expr.id)
            parts.reverse()
            if parts[0] == self.selfname:
                return '.'.join(['this', *parts[1:]])
            found = imported.get(parts[0], [])
            if len(found) == 1:
                rest = '.'.join(parts[1:])
                base = found[0]
                if '#' in base:
                    return base + ('.' + rest if rest else '')
                return base + ('#' + rest if rest else '')
            return '.'.join(parts)

        def held(self, expr):
            base = expr
            while isinstance(base, ast.Attribute):
                base = base.value
            return isinstance(base, ast.Name) and (base is not expr and base.id == self.selfname or base is expr and base.id.isupper())

        def place(self, expr):
            # A field or variable that can hold a list or dictionary.
            if isinstance(expr, ast.Name):
                return expr.id
            if isinstance(expr, ast.Attribute) and isinstance(expr.value, ast.Name) and expr.value.id == self.selfname:
                return 'this.' + expr.attr
            return None

        def hold(self, name, key, value, line, by=None):
            # One thing a list or dictionary holds: its key and what it is (names only).
            if isinstance(value, ast.IfExp):
                self.hold(name, key, value.body, line, by); self.hold(name, key, value.orelse, line, by)
                return
            kind = self.spec(value)
            if isinstance(value, (ast.Name, ast.Attribute)) and not kind.startswith('param:'):
                found = self.target(value)
                if found and not found.startswith('this.'):
                    kind = 'ref:' + found
            out['holds'].append([self.owner, name, '|'.join([(simple_key(key) if key is not None else None) or '', kind, by or '']), line])

        def contents(self, name, value, line):
            # What is put in when the list or dictionary is made.
            if isinstance(value, ast.Call):
                short = value.func.attr if isinstance(value.func, ast.Attribute) else value.func.id if isinstance(value.func, ast.Name) else None
                if short in ('ModuleDict', 'ModuleList', 'dict', 'list', 'tuple', 'OrderedDict'):
                    if value.args:
                        self.contents(name, value.args[0], line)
                    for word in value.keywords:
                        if word.arg:
                            self.hold(name, ast.Constant(value=word.arg), word.value, line)
                return
            if isinstance(value, ast.Dict):
                for key, item in zip(value.keys, value.values):
                    if key is not None:
                        self.hold(name, key, item, line)
            elif isinstance(value, (ast.List, ast.Tuple)):
                for item in value.elts:
                    if isinstance(item, ast.Tuple) and len(item.elts) == 2 and isinstance(item.elts[0], ast.Constant):
                        self.hold(name, item.elts[0], item.elts[1], line)
                    elif not isinstance(item, (ast.Constant, ast.Starred)):
                        self.hold(name, None, item, line)
            elif isinstance(value, (ast.DictComp, ast.ListComp)):
                by = dotted(value.generators[0].iter) or (dotted(value.generators[0].iter.func.value) if isinstance(value.generators[0].iter, ast.Call) and isinstance(value.generators[0].iter.func, ast.Attribute) else None)
                self.hold(name, None, value.value if isinstance(value, ast.DictComp) else value.elt, line, by)

        def rounds(self, target, source, line):
            # What a loop gives its variables: the items or the keys of what it goes through.
            if isinstance(source, ast.Call):
                func = source.func
                short = func.attr if isinstance(func, ast.Attribute) else func.id if isinstance(func, ast.Name) else None
                pair = isinstance(target, (ast.Tuple, ast.List)) and target.elts
                if short == 'enumerate' and source.args and pair and len(pair) == 2:
                    return self.rounds(pair[1], source.args[0], line)
                if short == 'zip' and pair and len(pair) == len(source.args):
                    for one, part in zip(pair, source.args):
                        self.rounds(one, part, line)
                    return
                if short in ('tqdm', 'list', 'tuple', 'sorted', 'reversed') and source.args:
                    return self.rounds(target, source.args[0], line)
                if isinstance(func, ast.Attribute) and short in ('items', 'values', 'keys') and not source.args:
                    place = self.place(func.value)
                    if place:
                        if short == 'items' and pair and len(pair) == 2:
                            self.named(pair[0], 'key:' + place, line); self.named(pair[1], 'item:' + place, line)
                        elif short != 'items':
                            self.named(target, ('item:' if short == 'values' else 'key:') + place, line)
                    return
            place = self.place(source)
            if place and isinstance(target, ast.Name):
                return self.named(target, 'each:' + place, line)
            self.assign(target, source, line)

        def named(self, target, kind, line):
            if isinstance(target, ast.Name):
                out['assigns'].append([self.owner, target.id, kind, line])

        def spec(self, value):
            if isinstance(value, ast.Call):
                func = value.func
                if isinstance(func, ast.Attribute) and func.attr in IDENTITY:
                    return self.spec(func.value)
                name = self.target(func)
                if name is None:
                    return '?'
                last = name.replace('#', '.').split('.')[-1]
                if last in CONTAINERS and value.args:
                    return self.spec(value.args[0])
                return 'call:' + name
            if isinstance(value, (ast.List, ast.Tuple)) and value.elts:
                return self.spec(value.elts[0])
            if isinstance(value, (ast.ListComp, ast.GeneratorExp)):
                return self.spec(value.elt)
            if isinstance(value, ast.Name):
                if value.id == self.selfname:
                    return 'this'
                return ('param:' if value.id in self.params else 'var:') + value.id
            if isinstance(value, ast.Attribute):
                name = self.target(value)
                return 'member:' + name if name and '#' not in name else '?'
            if isinstance(value, ast.Subscript):
                return self.spec(value.value)
            if isinstance(value, ast.IfExp):
                return self.spec(value.body)
            return '?'

        def symbol(self, node, kind):
            index = len(out['symbols'])
            out['symbols'].append([node.name, kind, self.owner, node.lineno, node.end_lineno])
            for decorator in node.decorator_list:
                func = decorator.func if isinstance(decorator, ast.Call) else decorator
                name = self.target(func) or ''
                plain = name.replace('#', '.').split('.')
                if len(plain) >= 2 and plain[-1].startswith('register'):
                    out['registers'].append([index, plain[-2], node.lineno])
            return index

        def visit_FunctionDef(self, node):
            inside_class = self.owner is not None and out['symbols'][self.owner][1] == 'class'
            index = self.symbol(node, 'method' if inside_class else 'function')
            names = [a.arg for a in [*node.args.posonlyargs, *node.args.args]]
            selfname = names[0] if inside_class and names and not any(
                isinstance(d, ast.Name) and d.id == 'staticmethod' for d in node.decorator_list) else None
            functions.append((index, node, selfname))
            params = [n for n in names if n != selfname]
            if params:
                out['params'].append([index, params, node.lineno])
            saved = (self.owner, self.selfname, self.params)
            self.owner, self.selfname, self.params = index, selfname, frozenset(params)
            for statement in node.body:
                self.visit(statement)
            self.owner, self.selfname, self.params = saved

        visit_AsyncFunctionDef = visit_FunctionDef

        def visit_ClassDef(self, node):
            index = self.symbol(node, 'class')
            for base in node.bases:
                name = self.target(base)
                if name:
                    out['bases'].append([index, name, node.lineno])
            saved = (self.owner, self.selfname, self.params)
            self.owner, self.selfname, self.params = index, None, frozenset()
            for statement in node.body:
                self.visit(statement)
            self.owner, self.selfname, self.params = saved

        def assign(self, target, value, line):
            if isinstance(target, ast.Name):
                name = target.id
            elif isinstance(target, ast.Attribute) and isinstance(target.value, ast.Name) and target.value.id == self.selfname:
                name = 'this.' + target.attr
            else:
                return
            kind = self.spec(value)
            if kind != '?':
                out['assigns'].append([self.owner, name, kind, line])
            self.contents(name, value, line)
            if isinstance(value, ast.Subscript) and self.held(value.value) and dotted(value.slice):
                # Taken by a name: norm = NORMS[cfg.norm].
                out['picks'].append([self.owner, self.target(value.value), dotted(value.slice), line])

        def visit_Assign(self, node):
            for target in node.targets:
                if isinstance(target, ast.Tuple) and isinstance(node.value, ast.Tuple) and len(target.elts) == len(node.value.elts):
                    for t, v in zip(target.elts, node.value.elts):
                        self.assign(t, v, node.lineno)
                elif isinstance(target, ast.Subscript) and self.place(target.value):
                    # Put in one by one: self.heads[name] = build_head(cfg).
                    self.hold(self.place(target.value), target.slice, node.value, node.lineno, None if simple_key(target.slice) else dotted(target.slice))
                else:
                    self.assign(target, node.value, node.lineno)
            self.generic_visit(node)

        def visit_AnnAssign(self, node):
            if node.value is not None:
                self.assign(node.target, node.value, node.lineno)
            self.generic_visit(node)

        def visit_For(self, node):
            self.rounds(node.target, node.iter, node.lineno)
            self.generic_visit(node)

        def visit_comprehension(self, node):
            self.rounds(node.target, node.iter, node.iter.lineno)
            self.generic_visit(node)

        def visit_Return(self, node):
            if node.value is not None and self.owner is not None:
                kind = self.spec(node.value)
                if kind != '?':
                    out['returns'].append([self.owner, kind, node.lineno])
            self.generic_visit(node)

        def visit_Call(self, node):
            name = self.target(node.func)
            if name:
                args = [self.spec(a) for a in node.args]
                call_index[id(node)] = len(out['calls'])
                out['calls'].append([self.owner, name, args, node.func.lineno, node.func.end_lineno])
                if isinstance(node.func, ast.Subscript) and dotted(node.func.slice):
                    # Which name decides the item that is called: HEADS[cfg.type](...).
                    out['picks'].append([self.owner, name, dotted(node.func.slice), node.func.lineno])
                place = self.place(node.func.value) if isinstance(node.func, ast.Attribute) else None
                if place and node.func.attr == 'append' and len(node.args) == 1 and isinstance(node.args[0], (ast.Call, ast.Name, ast.IfExp)):
                    self.hold(place, None, node.args[0], node.lineno)
                elif place and node.func.attr == 'update' and len(node.args) == 1:
                    self.contents(place, node.args[0], node.lineno)
                elif place and node.func.attr == 'add_module' and len(node.args) == 2:
                    self.hold(place, node.args[0], node.args[1], node.lineno)
            self.generic_visit(node)

    Index().visit(tree)
    # A function's own list matters only when the function goes through it or picks from it; results it collects do not.
    used = {(owner, kind.split(':', 1)[-1]) for owner, _, kind, _ in out['assigns'] if kind.split(':', 1)[0] in ('key', 'item', 'each', 'member', 'var')}
    used |= {(owner, name) for owner, name, _, _ in out['picks']}
    out['holds'] = [item for item in out['holds'] if item[1].startswith('this.') or item[0] is None
        or out['symbols'][item[0]][1] == 'class' or (item[0], item[1]) in used]

    # The shape of each function: its calls in the order they run, with branches, loops, returns and error paths.
    # Names only. Lambdas and nested functions run later, so they are not part of the caller's steps.
    def names_of(expr):
        # What a branch tests or a loop goes over: its values, not the functions wrapped around them (tqdm(enumerate(x)) -> x).
        found, callees = [], set()
        for node in (ast.walk(expr) if expr is not None else []):
            if isinstance(node, ast.Call):
                callees.add(id(node.func))
        for node in (ast.walk(expr) if expr is not None else []):
            if id(node) in callees:
                continue
            if isinstance(node, (ast.Attribute, ast.Name)):
                parts, cur = [], node
                while isinstance(cur, ast.Attribute):
                    parts.append(cur.attr); cur = cur.value
                if isinstance(cur, ast.Name):
                    parts.append(cur.id)
                    name = '.'.join(reversed(parts))
                    if not any(f == name or f.startswith(name + '.') for f in found):
                        found = [f for f in found if not name.startswith(f + '.')] + [name]
        return found[:3]

    def check_of(test):
        # What a branch checks, in names: ['is', 'head', ['RayHead']], ['eq', 'name', ['psd']], ['none', 'x'], ['on', 'flag'].
        # A compared text is kept only for a loop's own variable, when it is a plain lowercase name (a dictionary key).
        if isinstance(test, ast.UnaryOp) and isinstance(test.op, ast.Not):
            inner = check_of(test.operand)
            return ['not', inner] if inner else None
        if isinstance(test, ast.BoolOp):
            parts = [check_of(value) for value in test.values][:4]
            return ['and' if isinstance(test.op, ast.And) else 'or', *parts] if any(parts) else None
        if isinstance(test, ast.Call) and isinstance(test.func, ast.Name) and test.func.id == 'isinstance' and len(test.args) == 2:
            name, kinds = dotted(test.args[0]), test.args[1].elts if isinstance(test.args[1], ast.Tuple) else [test.args[1]]
            kinds = [(dotted(kind) or '').split('.')[-1] for kind in kinds]
            return ['is', name, kinds[:8]] if name and all(kinds) else None
        if isinstance(test, ast.Compare) and len(test.ops) == 1:
            return check_compare(test) or compared(test)
        if isinstance(test, ast.Call) and dotted(test.func):
            return ['call', dotted(test.func)]
        name = dotted(test)
        return ['on', name] if name else None

    def operand(node):
        # One side of a comparison: a name, a short number, or len(name). Never a text.
        if isinstance(node, ast.Constant) and type(node.value) in (int, float) and len(str(node.value)) <= 8:
            return str(node.value)
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == 'len' and len(node.args) == 1 and dotted(node.args[0]):
            return 'len(' + dotted(node.args[0]) + ')'
        return dotted(node)

    def compared(test):
        signs = {ast.Lt: '<', ast.LtE: '<=', ast.Gt: '>', ast.GtE: '>=', ast.Eq: '=', ast.NotEq: '!=', ast.Is: '=', ast.IsNot: '!=', ast.In: 'in', ast.NotIn: 'not in'}
        left, right = operand(test.left), operand(test.comparators[0])
        return ['cmp', left, signs[type(test.ops[0])], right] if left and right else None

    def check_compare(test):
            op, left, right = test.ops[0], test.left, test.comparators[0]
            if isinstance(right, ast.Constant) and right.value is None and isinstance(op, (ast.Is, ast.IsNot, ast.Eq, ast.NotEq)):
                name = dotted(left)
                found = ['none', name] if name else None
                return ['not', found] if found and isinstance(op, (ast.IsNot, ast.NotEq)) else found
            def value(node, name):
                key = simple_key(node)
                return key if key and (isinstance(node, ast.Attribute) or name in ctx.get('rounds', ())) else None
            if isinstance(op, (ast.Eq, ast.NotEq, ast.Is, ast.IsNot)):
                name = dotted(left)
                key = value(right, name) if name else None
                found = ['eq', name, [key]] if key else None
                return ['not', found] if found and isinstance(op, (ast.NotEq, ast.IsNot)) else found
            if isinstance(op, (ast.In, ast.NotIn)):
                name, found = dotted(left), None
                if name and isinstance(right, (ast.Tuple, ast.List, ast.Set)):
                    keys = [value(item, name) for item in right.elts]
                    found = ['eq', name, keys[:12]] if keys and all(keys) else None
                elif isinstance(left, ast.Constant) and dotted(right):
                    key = value(left, dotted(right))
                    found = ['has', dotted(right), [key]] if key else None
                return ['not', found] if found and isinstance(op, ast.NotIn) else found
            return None

    def expr_items(expr):
        items = []

        def visit(node):
            if isinstance(node, (ast.Lambda, ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                return
            if isinstance(node, (ast.ListComp, ast.GeneratorExp, ast.SetComp, ast.DictComp)):
                inner = []
                for child in ast.iter_child_nodes(node):
                    inner.extend(expr_items(child))
                if inner:
                    items.append(['loop', 'each', names_of(node.generators[0].iter), inner])
                return
            if isinstance(node, ast.Call):
                func = node.func
                short = func.attr if isinstance(func, ast.Attribute) else func.id if isinstance(func, ast.Name) else None
                if short == 'gather':
                    together = []
                    for arg in node.args:
                        together.extend(expr_items(arg))
                    if together:
                        items.append(['par', together])
                    return
                for child in ast.iter_child_nodes(node):
                    visit(child)
                if id(node) in call_index:
                    items.append(call_index[id(node)])
                return
            for child in ast.iter_child_nodes(node):
                visit(child)

        if expr is not None:
            visit(expr)
        return items

    # Data: for each call, the names it reads and writes (locals, self.attr, a local's snake_case key). Names only.
    # '@N' is the result of call N used by another call or step; '~x' means the call changes x in place.
    ctx = {'locals': frozenset(), 'self': None, 'io': {}}

    def dname(node):
        if isinstance(node, ast.Name):
            return node.id if node.id in ctx['locals'] else None
        if isinstance(node, ast.Attribute):
            base, parts = node, []
            while isinstance(base, ast.Attribute):
                parts.append(base.attr); base = base.value
            if isinstance(base, ast.Name):
                if base.id == ctx['self']:
                    return 'self.' + parts[-1]
                return base.id + '.' + parts[-1] if base.id in ctx['locals'] else None
            return None
        if isinstance(node, ast.Subscript):
            base, key = dname(node.value), node.slice
            if base and isinstance(key, ast.Constant) and isinstance(key.value, str) and key.value.isidentifier() and key.value.islower() and len(key.value) <= 40:
                return base + '.' + key.value
            return base
        return None

    def direct(expr, names, calls):
        # What an expression reads itself, and the calls whose results it uses (not what those calls read).
        if expr is None or isinstance(expr, (ast.Lambda, ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            return
        if isinstance(expr, ast.Call) and id(expr) in call_index:
            if call_index[id(expr)] not in calls:
                calls.append(call_index[id(expr)])
            return
        if isinstance(getattr(expr, 'ctx', None), ast.Store):
            return
        if isinstance(expr, (ast.Name, ast.Attribute, ast.Subscript)):
            name = dname(expr)
            if name:
                if name not in names:
                    names.append(name)
                if isinstance(expr, ast.Subscript):
                    direct(expr.slice, names, calls)
                return
        for child in ast.iter_child_nodes(expr):
            direct(child, names, calls)

    def reads_of(expr):
        names, calls = [], []
        direct(expr, names, calls)
        return (names + ['@' + str(c) for c in calls])[:10]

    def calls_io(node):
        # Every call reads its arguments and the object it is called on; by default its result goes to its user.
        stack = [node]
        while stack:
            cur = stack.pop()
            if isinstance(cur, (ast.Lambda, ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and cur is not node:
                continue
            if isinstance(cur, ast.Call) and id(cur) in call_index:
                names, calls = [], []
                for part in [*cur.args, *[k.value for k in cur.keywords]]:
                    direct(part, names, calls)
                if isinstance(cur.func, ast.Attribute):
                    direct(cur.func.value, names, calls)
                ctx['io'][call_index[id(cur)]] = [(names + ['@' + str(c) for c in calls])[:10], ['@' + str(call_index[id(cur)])]]
            stack.extend(ast.iter_child_nodes(cur))

    def targets_of(target, found):
        if isinstance(target, (ast.Tuple, ast.List)):
            for element in target.elts:
                targets_of(element, found)
        elif isinstance(target, ast.Starred):
            targets_of(target.value, found)
        else:
            name = dname(target)
            if name and name not in found:
                found.append(name)
        return found

    def the_call(expr):
        expr = expr.value if isinstance(expr, ast.Await) else expr
        return call_index.get(id(expr)) if isinstance(expr, ast.Call) else None

    def writes_into(value, writes):
        # The value's call writes the targets itself; anything more (math, several calls) is one 'op' step.
        if value is None or not writes:
            return []
        call = the_call(value)
        if call is not None and call in ctx['io']:
            ctx['io'][call][1] = writes[:6]
            return []
        # Kept even when it reads nothing (samples = []): the name is made here, from a plain value, and a loop that
        # resets its list this way does not feed the next round.
        return [['op', reads_of(value), writes[:6]]]

    def data(node):
        if isinstance(node, (ast.Assign, ast.AnnAssign)):
            writes = []
            for target in (node.targets if isinstance(node, ast.Assign) else [node.target]):
                targets_of(target, writes)
            return writes_into(node.value, writes)
        if isinstance(node, ast.AugAssign):
            writes = targets_of(node.target, [])
            return [['op', (writes + reads_of(node.value))[:10], writes[:6]]] if writes else []
        if isinstance(node, ast.Expr):
            call = the_call(node.value)
            if call is not None and call in ctx['io']:
                func = (node.value.value if isinstance(node.value, ast.Await) else node.value).func
                changed = dname(func.value) if isinstance(func, ast.Attribute) else None
                ctx['io'][call][1] = ['~' + changed] if changed else []
        return []

    def block(body):
        items = []
        for statement in body:
            items.extend(step(statement))
        return items

    def step(node):
        return [*plain_step(node), *data(node)]

    def plain_step(node):
        if isinstance(node, ast.If):
            head, test, arms, labels, checks = expr_items(node.test), names_of(node.test), [block(node.body)], ['if'], [check_of(node.test)]
            rest = node.orelse
            while len(rest) == 1 and isinstance(rest[0], ast.If):
                head += expr_items(rest[0].test)
                test += [n for n in names_of(rest[0].test) if n not in test]
                arms.append(block(rest[0].body)); labels.append('elif'); checks.append(check_of(rest[0].test))
                rest = rest[0].orelse
            arms.append(block(rest)); labels.append('else')
            return head + ([['if', test[:3], arms, labels, [*checks, None]]] if any(arms) else [])
        if isinstance(node, (ast.For, ast.AsyncFor)):
            body = block(node.body)
            each = writes_into(node.iter, targets_of(node.target, [])) if body else []
            return expr_items(node.iter) + ([['loop', 'for', names_of(node.iter)[:1], each + body]] if body else [])
        if isinstance(node, ast.While):
            body = expr_items(node.test) + block(node.body)
            return [['loop', 'while', names_of(node.test), body, check_of(node.test)]] if body else []
        if isinstance(node, (ast.With, ast.AsyncWith)):
            head = []
            for item in node.items:
                head += expr_items(item.context_expr)
                if item.optional_vars is not None:
                    head += writes_into(item.context_expr, targets_of(item.optional_vars, []))
            return head + block(node.body)
        if isinstance(node, ast.Try) or type(node).__name__ == 'TryStar':
            body, handlers, final = block(node.body) + block(node.orelse), [block(h.body) for h in node.handlers], block(node.finalbody)
            handlers = [h for h in handlers if h]
            return ([['try', body, handlers]] if handlers else body) + final
        if isinstance(node, ast.Return):
            return expr_items(node.value) + [['ret', reads_of(node.value)] if node.value is not None else ['ret']]
        if isinstance(node, ast.Raise):
            return expr_items(node.exc) + [['raise']]
        if type(node).__name__ == 'Match':
            arms = [block(case.body) for case in node.cases]
            return expr_items(node.subject) + ([['if', names_of(node.subject), arms, ['case'] * len(arms)]] if any(arms) else [])
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            return []
        # yield hands a value out and goes on: a result, given piece by piece.
        value = getattr(node, 'value', None) if isinstance(node, (ast.Expr, ast.Assign, ast.AnnAssign)) else None
        return expr_items(node) + ([['yield', reads_of(value.value)]] if isinstance(value, (ast.Yield, ast.YieldFrom)) else [])

    def with_io(items):
        # Each call number is followed by its data: ['io', call, reads, writes].
        result = []
        for item in items:
            if isinstance(item, int):
                result.append(item)
                if item in ctx['io']:
                    result.append(['io', item, *ctx['io'][item]])
            elif item[0] == 'if':
                result.append(['if', item[1], [with_io(arm) for arm in item[2]], *item[3:]])
            elif item[0] == 'loop':
                result.append(['loop', item[1], item[2], with_io(item[3]), *item[4:]])
            elif item[0] == 'try':
                result.append(['try', with_io(item[1]), [with_io(arm) for arm in item[2]]])
            elif item[0] == 'par':
                result.append(['par', with_io(item[1])])
            else:
                result.append(item)
        return result

    for index, node, selfname in functions:
        args = node.args
        names = {a.arg for a in [*args.posonlyargs, *args.args, *args.kwonlyargs]}
        names.update(a.arg for a in [args.vararg, args.kwarg] if a)
        for sub in ast.walk(node):
            if isinstance(sub, ast.Name) and isinstance(sub.ctx, ast.Store):
                names.add(sub.id)
            elif isinstance(sub, (ast.FunctionDef, ast.AsyncFunctionDef)) and sub is not node:
                names.add(sub.name)
        names.discard(selfname)
        ctx['locals'], ctx['self'], ctx['io'] = frozenset(names), selfname, {}
        ctx['rounds'] = {name.id for sub in ast.walk(node) if isinstance(sub, (ast.For, ast.AsyncFor, ast.comprehension))
            for name in ast.walk(sub.target) if isinstance(name, ast.Name)}
        for statement in node.body:
            calls_io(statement)
        shape = block(node.body)
        if shape:
            out['shapes'].append([index, with_io(shape)])
    return out

sources = json.loads(sys.stdin.buffer.read().decode('utf-8'))
results = []
for source in sources:
    try:
        results.append(index(source))
    except Exception as error:
        results.append({'error': type(error).__name__})
sys.stdout.write(json.dumps(results))
`;

// A shape with its calls renamed (call numbers to relation IDs, or relation IDs to fact indexes); unknown calls drop out.
// Data names '@N' (the result of call N) are renamed the same way; key turns the text after '@' into what call takes.
export function shapeIds(items, call, key = value => value) {
  const data = list => (Array.isArray(list) ? list : []).flatMap(name => {
    if (typeof name !== 'string') return [];
    if (!name.startsWith('@')) return [name];
    const id = call(key(name.slice(1)));
    return id === undefined || id === null ? [] : ['@' + id];
  });
  const seq = list => (list ?? []).flatMap(item => {
    if (typeof item === 'number' || typeof item === 'string') { const id = call(item); return id === undefined || id === null ? [] : [id]; }
    switch (item[0]) {
      case 'if': return [['if', item[1], item[2].map(seq), ...item.slice(3)]];
      case 'loop': return [['loop', item[1], item[2], seq(item[3]), ...item.slice(4)]];
      case 'try': return [['try', seq(item[1]), item[2].map(seq)]];
      case 'par': return [['par', seq(item[1])]];
      case 'cb': { const id = call(item[1]); return [['cb', id ?? -1, seq(item[2])]]; }
      case 'io': { const id = call(item[1]); return [['io', id ?? -1, data(item[2]), data(item[3])]]; }
      case 'op': return [['op', data(item[1]), data(item[2])]];
      case 'yield': return [['yield', data(item[1])]];
      case 'ret': return [item.length > 1 ? ['ret', data(item[1])] : ['ret']];
      default: return [item];
    }
  });
  return seq(items);
}

const typedSpec = value => /^(?:call:|param:|var:|member:)/.test(value) || value === 'this';

export class PythonAdapter extends StructureAdapter {
  id='python-ast-v2';
  executable;
  prepared=new Map();
  supports(path){return /\.py$/i.test(path);}
  // Reads many files at once in a few interpreters side by side; extract() then uses the prepared results.
  async prepare(items) {
    if (!items.length) return;
    // Finds the interpreter first. Without one there is nothing to start.
    if (!this.executable) try { this.run([''], 20000); } catch { return; }
    const batches = [], count = Math.max(1, Math.min(6, availableParallelism() - 1));
    let batch = [], size = 0;
    const share = Math.max(400_000, items.reduce((sum, item) => sum + item.text.length, 0) / (count * 3));
    for (const item of items) {
      batch.push(item); size += item.text.length;
      if (size >= share || batch.length === 150) { batches.push(batch); batch = []; size = 0; }
    }
    if (batch.length) batches.push(batch);
    const work = async () => {
      for (let next; (next = batches.shift());) {
        const results = await this.start(next.map(item => item.text), 120000).catch(() => null);
        if (results) next.forEach((item, i) => this.prepared.set(item.path, { text: item.text, result: results[i] }));
      }
    };
    await Promise.all(Array.from({ length: count }, work));
  }
  arguments(executable) {
    // Packed: Windows allows about 32,000 characters on a command line.
    packed ??= deflateSync(pythonIndex).toString('base64');
    return [...(executable === 'py' ? ['-3'] : []), '-I', '-S', '-c', 'import sys,zlib,base64;exec(zlib.decompress(base64.b64decode(sys.argv[1])))', packed];
  }
  start(sources, timeout) {
    return new Promise((resolve, reject) => {
      const child = spawn(this.executable, this.arguments(this.executable), { windowsHide: true, timeout, stdio: ['pipe', 'pipe', 'ignore'] }), out = [];
      child.on('error', reject);
      child.stdout.on('data', part => out.push(part));
      child.on('close', code => { try { if (code !== 0) throw Error('Python source could not be indexed'); resolve(JSON.parse(Buffer.concat(out).toString('utf8'))); } catch (error) { reject(error); } });
      child.stdin.on('error', () => {});
      child.stdin.end(JSON.stringify(sources));
    });
  }
  run(sources, timeout) {
    if(this.executable===null)throw Error('Python 3 is unavailable');
    const candidates=this.executable?[this.executable]:process.platform==='win32'?['py','python','python3']:['python3','python'];
    let parsed;
    for(const executable of candidates) {
      parsed=spawnSync(executable,this.arguments(executable),{input:Buffer.from(JSON.stringify(sources)),encoding:'utf8',timeout,maxBuffer:256_000_000,windowsHide:true});
      if(parsed.status===0){this.executable=executable;break;}
      if(this.executable||parsed.error?.code==='ETIMEDOUT')break;
    }
    // No working Python 3 here (not installed, an old Python 2, or Windows' "python" shortcut to its store). Asked
    // again on the next sync, so installing it is enough.
    if(!this.executable&&parsed.error?.code!=='ETIMEDOUT'){this.executable=null;this.missing=true;}
    if(parsed.status!==0)throw Error('Python source could not be indexed');
    return JSON.parse(parsed.stdout);
  }
  extract({path,text,artifactId}) {
    const ready=this.prepared.get(path);
    const result=ready?.text===text?ready.result:this.run([text],8000)[0];
    this.prepared.delete(path);
    if(result.error)throw Error('Python source could not be indexed');
    const entities=[],relations=[],occurrences=new Map();
    for(const [rawName,kind,owner,startLine,endLine] of result.symbols) {
      const parentId=entities[owner]?.id??artifactId,name=rawName.slice(0,240);
      const key=JSON.stringify([parentId,kind,name]),ordinal=occurrences.get(key)??0;
      occurrences.set(key,ordinal+1);
      entities.push({id:stableId(key,ordinal),kind,name,artifactId,parentId,range:{startLine,endLine},tags:[],provenance:provenance(this.id)});
    }
    const ownerId=owner=>entities[owner]?.id??artifactId;
    const add=(kind,owner,targetName,line,extra)=>{
      if(typeof targetName!=='string'||!targetName||targetName.length>300)return;
      relations.push({id:stableId(ownerId(owner),kind,relations.length),kind,from:ownerId(owner),targetName,...(extra!==undefined?{extra:String(extra).slice(0,300)}:{}),
        range:{startLine:line,endLine:line},provenance:provenance(this.id,'extracted','unresolved')});
      return relations.at(-1).id;
    };
    for(const [local,target,line] of result.imports)add('imports',null,target,line,local);
    const callIds=result.calls.map(([owner,name,args,line])=>add('calls',owner,name,line,args.some(typedSpec)?args.map(a=>typedSpec(a)?a:'?').join(','):undefined));
    for(const [owner,name,spec,line] of result.assigns)add('assign',owner,name,line,spec);
    for(const [owner,params,line] of result.params)add('params',owner,params.join(','),line);
    for(const [owner,base,line] of result.bases)add('extends',owner,base,line);
    for(const [owner,registry,line] of result.registers)add('registers',owner,registry,line);
    for(const [owner,spec,line] of result.returns)add('returns',owner,spec,line);
    // What lists and dictionaries hold ('key|what|decided by') and the name that picks an item.
    for(const [owner,name,held,line] of result.holds??[])add('holds',owner,name,line,held);
    for(const [owner,name,by,line] of result.picks??[])add('picks',owner,name,line,by);
    // Shapes name calls by their relation, so compactFile can point them at the call facts.
    const shapes=new Map();
    for(const [owner,shape] of result.shapes??[]) if(entities[owner]) shapes.set(entities[owner].id,shapeIds(shape,index=>callIds[index],Number));
    return {entities,relations,shapes};
  }
}

export class GDScriptAdapter extends StructureAdapter {
  id='gdscript-v1';
  supports(path){return /\.gd$/i.test(path);}
  extract({text,artifactId}) {
    // Mask comments and strings before scanning syntax, including multiline strings.
    const source=text.replace(/"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|#[^\r\n]*/g,
      match=>match.replace(/[^\r\n]/g,' '));
    const lines=source.split('\n'),entities=[],relations=[],seen=new Map(),scopes=[];
    const indent=line=>line.match(/^[ \t]*/)[0].replace(/\t/g,'    ').length;
    for(let index=0;index<lines.length;index++) {
      const line=lines[index],startLine=index+1;
      if(!line.trim())continue;
      const depth=indent(line);
      while(scopes.length&&scopes.at(-1).depth>=depth)scopes.pop();
      const declaration=/^\s*(?:(?:static)\s+)?func\s+([A-Za-z_]\w*)\s*\(/.exec(line);
      if(declaration) {
        const name=declaration[1],ordinal=seen.get(name)??0;
        seen.set(name,ordinal+1);
        let end=index+1;
        while(end<lines.length&&(!lines[end].trim()||indent(lines[end])>depth))end++;
        while(end>index+1&&!lines[end-1].trim())end--;
        const id=stableId(artifactId,'function',name,ordinal);
        entities.push({id,kind:'function',name,artifactId,parentId:artifactId,range:{startLine,endLine:end},
          tags:[],provenance:provenance(this.id)});
        scopes.push({id,depth});
        continue;
      }
      const owner=scopes.at(-1);
      if(!owner)continue;
      const branch=/^\s*(?:if|elif)\s+(.+):\s*$/.exec(line);
      if(branch) {
        const names=[...new Set(branch[1].match(/[A-Za-z_]\w*/g))].slice(0,16);
        if(names.length) {
          const id=stableId(owner.id,'condition',startLine);
          entities.push({id,kind:'operation',name:('branch '+names.join(' ')).slice(0,240),artifactId,parentId:owner.id,
            range:{startLine,endLine:startLine},tags:[],provenance:provenance(this.id)});
        }
      }
      const returned=/^\s*return\s+([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s*\(/.exec(line);
      if(returned) {
        const id=stableId(owner.id,'return',startLine);
        entities.push({id,kind:'operation',name:('return '+returned[1]).slice(0,240),artifactId,parentId:owner.id,
          range:{startLine,endLine:startLine},tags:[],provenance:provenance(this.id)});
        relations.push({id:stableId(owner.id,'return',startLine,'relation'),kind:'return',from:owner.id,to:id,
          range:{startLine,endLine:startLine},provenance:provenance(this.id)});
      }
      for(const [,targetName] of line.matchAll(/\b([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s*\(/g)) {
        if(/^(if|elif|while|for|match|return|assert|not|and|or)$/.test(targetName))continue;
        relations.push({id:stableId(owner.id,'call',relations.length),kind:'calls',from:owner.id,targetName,
          range:{startLine,endLine:startLine},provenance:provenance(this.id,'extracted','unresolved')});
      }
    }
    return {entities,relations};
  }
}

export class AdapterRegistry {
  constructor(adapters=[new LogicManifestAdapter(),new MarkdownAdapter(),new PythonAdapter(),new JavaScriptAdapter(),new GDScriptAdapter()]){this.adapters=adapters;}
  register(adapter){if(!adapter.id||typeof adapter.extract!=='function')throw Error('Invalid adapter');this.adapters.push(adapter);return this;}
  find(path){return this.adapters.find(adapter=>adapter.supports(path));}
}
