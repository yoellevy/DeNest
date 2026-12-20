// TypeScript and JSX as the plain JavaScript tree the adapter already reads. Types are erased; the few that say which
// class a value is stay as a name (node.declared). Runs locally; nothing here reads files or sends anything.
// Which JSX elements count as calls follows Graphify (Apache-2.0, see graphify.NOTICE); the code here is our own.
import { parse } from '@babel/parser';

const wrappers = new Set(['TSAsExpression', 'TSSatisfiesExpression', 'TSNonNullExpression', 'TSTypeAssertion', 'TSInstantiationExpression', 'ParenthesizedExpression', 'ChainExpression']);
const erased = new Set(['TSInterfaceDeclaration', 'TSTypeAliasDeclaration', 'TSDeclareFunction', 'TSNamespaceExportDeclaration', 'TSAbstractMethodDefinition', 'TSAbstractPropertyDefinition',
  'TSIndexSignature', 'TSDeclareMethod', 'JSXText', 'JSXEmptyExpression']);
const typeKeys = new Set(['typeAnnotation', 'returnType', 'typeParameters', 'typeArguments', 'superTypeParameters', 'superTypeArguments', 'implements', 'decorators', 'predicate',
  'loc', 'start', 'end', 'range', 'extra', 'type']);
const isFunction = node => ['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(node?.type);
const identifier = (name, loc) => ({ type: 'Identifier', name, loc });

// The class a type names: Store, Promise<Store>, Readonly<Store>, Store | null. Anything else says nothing useful.
function declaredName(annotation) {
  let type = annotation?.type === 'TSTypeAnnotation' ? annotation.typeAnnotation : annotation;
  for (let i = 0; type && i < 6; i++) {
    if (type.type === 'TSParenthesizedType') { type = type.typeAnnotation; continue; }
    if (type.type === 'TSUnionType') {
      const kinds = type.types.filter(item => !['TSNullKeyword', 'TSUndefinedKeyword'].includes(item.type));
      if (kinds.length !== 1) return null;
      type = kinds[0]; continue;
    }
    if (type.type !== 'TSTypeReference') return null;
    // React.MouseEvent: only useful to know that it is a library's.
    if (type.typeName.type !== 'Identifier') { const { left, right } = type.typeName; return left.type === 'Identifier' ? left.name + '.' + right.name : null; }
    const inner = (type.typeParameters ?? type.typeArguments)?.params;
    if (['Promise', 'Readonly', 'NonNullable'].includes(type.typeName.name) && inner?.length === 1) { type = inner[0]; continue; }
    return type.typeName.name;
  }
  return null;
}

// The types a file declares, and for object types what each member is: interface Props { app: App } gives app → App.
let shapes = new Map();
const membersOf = list => Object.fromEntries(list.filter(item => item.type === 'TSPropertySignature' && item.key?.type === 'Identifier' && !item.computed)
  .map(item => [item.key.name, declaredName(item.typeAnnotation)]).filter(([, name]) => name));
function declaredTypes(body) {
  const found = new Map();
  const walk = node => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (!node.type) return;
    if (node.type === 'TSInterfaceDeclaration') found.set(node.id.name, membersOf(node.body.body));
    else if (node.type === 'TSTypeAliasDeclaration') found.set(node.id.name, node.typeAnnotation.type === 'TSTypeLiteral' ? membersOf(node.typeAnnotation.members) : {});
    else if (['TSEnumDeclaration', 'ClassDeclaration', 'TSModuleDeclaration'].includes(node.type) && node.id?.name) found.set(node.id.name, {});
    else if (node.type === 'TSTypeParameter') found.set(node.name?.name ?? node.name, {});
    for (const [key, value] of Object.entries(node)) if (value && typeof value === 'object' && !['loc', 'extra'].includes(key)) walk(value);
  };
  walk(body);
  return found;
}
// function Page({ app }: Props): what app is, from the members of its type.
function patternMembers(annotation) {
  const type = annotation?.typeAnnotation;
  if (type?.type === 'TSTypeLiteral') return membersOf(type.members);
  if (type?.type === 'TSIntersectionType') return Object.assign({}, ...type.types.map(item => patternMembers({ typeAnnotation: item })));
  const name = type?.type === 'TSTypeReference' ? declaredName(type) : null;
  return name && shapes.get(name) || {};
}

const calleeName = node => node?.type === 'Identifier' ? node.name : node?.type === 'MemberExpression' && !node.computed ? node.property.name : null;
// const Card = memo(() => …) or useCallback(() => …, []): the function itself, so it keeps the variable's name.
function unwrapped(node, byName) {
  for (let i = 0; i < 4 && node?.type === 'CallExpression'; i++) {
    const name = calleeName(node.callee), first = node.arguments[0];
    if (/^(?:memo|forwardRef|observer|useCallback|cache)$/.test(name ?? '') && (isFunction(first) || first?.type === 'CallExpression' || byName && first?.type === 'Identifier')) { node = first; continue; }
    // export default withRouter(Page), connect(state)(Page)
    if (byName && first?.type === 'Identifier' && (/^with[A-Z]/.test(name ?? '') || calleeName(node.callee?.callee) === 'connect')) return first;
    return null;
  }
  return isFunction(node) || byName && node?.type === 'Identifier' ? node : null;
}
// const Page = lazy(() => import('./Page')) is an import of Page.
function lazyImport(item) {
  if (item.id?.type !== 'Identifier' || item.init?.type !== 'CallExpression' || !/^(?:lazy|dynamic)$/.test(calleeName(item.init.callee) ?? '')) return null;
  let body = isFunction(item.init.arguments[0]) ? item.init.arguments[0].body : null, imported = 'default';
  if (body?.type === 'CallExpression' && calleeName(body.callee) === 'then') {
    const picked = body.arguments[0]?.body, value = picked?.type === 'ObjectExpression' ? picked.properties[0]?.value : picked;
    if (value?.type !== 'MemberExpression' || value.computed) return null;
    imported = value.property.name; body = body.callee.object;
  }
  if (body?.type !== 'ImportExpression' || typeof body.source?.value !== 'string') return null;
  return { type: 'ImportDeclaration', loc: item.loc, source: body.source, specifiers: [imported === 'default'
    ? { type: 'ImportDefaultSpecifier', local: item.id, loc: item.loc } : { type: 'ImportSpecifier', local: item.id, imported: identifier(imported, item.loc), loc: item.loc }] };
}

function statements(list) {
  return list.flatMap(item => {
    const node = clean(item);
    if (!node) return [];
    if (node.type !== 'VariableDeclaration' || node.declarations.length !== 1) return [node];
    return [lazyImport(node.declarations[0]) ?? node];
  });
}

const sequence = (items, loc) => items.length === 1 ? items[0] : items.length ? { type: 'SequenceExpression', expressions: items, loc } : { type: 'Literal', value: null, loc };
function tagOf(node) {
  if (node.type === 'JSXIdentifier') return identifier(node.name, node.loc);
  if (node.type === 'JSXMemberExpression') return { type: 'MemberExpression', computed: false, object: node.object.name === 'this' ? { type: 'ThisExpression', loc: node.loc } : tagOf(node.object), property: identifier(node.property.name, node.loc), loc: node.loc };
  return null;
}
// <Card onSave={save}><List/></Card>: a call to Card with its properties, then what is inside it. Plain elements (<div>)
// are not calls; only the code in their properties and children counts. Texts are dropped.
function element(node) {
  const children = node.children.map(clean).filter(Boolean);
  if (node.type === 'JSXFragment') return sequence(children, node.loc);
  const opening = node.openingElement, properties = [];
  for (const attribute of opening.attributes) {
    if (attribute.type === 'JSXSpreadAttribute') { properties.push({ type: 'SpreadElement', argument: clean(attribute.argument), loc: attribute.loc }); continue; }
    const value = attribute.value && attribute.value.type !== 'Literal' ? clean(attribute.value) : null;
    if (!value || value.type === 'Literal') continue;
    const name = attribute.name.type === 'JSXIdentifier' && /^[A-Za-z_$][\w$]*$/.test(attribute.name.name) ? attribute.name.name : null;
    properties.push(name ? { type: 'Property', kind: 'init', computed: false, key: identifier(name, attribute.loc), value, loc: attribute.loc, ...(/^on[A-Z]/.test(name) ? { handler: name } : {}) }
      : { type: 'SpreadElement', argument: value, loc: attribute.loc });
  }
  const props = properties.length ? [{ type: 'ObjectExpression', properties, loc: opening.loc }] : [];
  const tag = tagOf(opening.name);
  if (!tag || tag.type === 'Identifier' && !/^[A-Z_$]/.test(tag.name)) return sequence([...props, ...children], opening.loc);
  // A function as a child (<List>{item => …}</List>) is handed to the component, which runs it.
  const call = { type: 'CallExpression', callee: tag, arguments: [...props, ...children.filter(isFunction)], loc: opening.loc };
  return sequence([call, ...children.filter(child => !isFunction(child))], opening.loc);
}

function clean(node) {
  if (!node || typeof node !== 'object') return node;
  if (erased.has(node.type) || node.declare) return null;
  if (wrappers.has(node.type)) return clean(node.expression);
  switch (node.type) {
    case 'JSXElement': case 'JSXFragment': return element(node);
    case 'JSXExpressionContainer': case 'JSXSpreadChild': return clean(node.expression);
    case 'TSEnumDeclaration': return { type: 'VariableDeclaration', kind: 'const', loc: node.loc, declarations: [{ type: 'VariableDeclarator', id: identifier(node.id.name, node.id.loc), init: { type: 'ObjectExpression', properties: [], loc: node.loc }, loc: node.loc }] };
    case 'TSModuleDeclaration': return node.body?.type === 'TSModuleBlock' ? { type: 'BlockStatement', loc: node.loc, body: statements(node.body.body.map(item => item.type === 'ExportNamedDeclaration' && item.declaration ? item.declaration : item)) } : null;
    case 'TSExportAssignment': return { type: 'ExportDefaultDeclaration', declaration: clean(node.expression), loc: node.loc };
    case 'TSImportEqualsDeclaration': return node.moduleReference.type !== 'TSExternalModuleReference' ? null
      : { type: 'ImportDeclaration', source: node.moduleReference.expression, loc: node.loc, specifiers: [{ type: 'ImportDefaultSpecifier', local: identifier(node.id.name, node.id.loc), loc: node.loc }] };
    case 'MethodDefinition': if (!node.value?.body) return null; break; // An overload: only its signature.
  }
  if (node.type === 'Identifier') {
    const declared = declaredName(node.typeAnnotation);
    return { type: 'Identifier', name: node.name, loc: node.loc, ...(declared ? { declared } : {}) };
  }
  const out = { type: node.type, loc: node.loc };
  const fields = [];
  for (const [key, value] of Object.entries(node)) {
    if (typeKeys.has(key)) continue;
    if (Array.isArray(value)) {
      if (key === 'params') {
        out.params = value.filter(param => param.name !== 'this').map(param => {
          if (param.type !== 'TSParameterProperty') return clean(param);
          const inner = clean(param.parameter);
          fields.push(inner.type === 'AssignmentPattern' ? inner.left : inner);
          return inner;
        });
      } else if (key === 'body') out.body = statements(value);
      // Holes keep their place in [, second]; erased items are left out.
      else out[key] = value.flatMap(item => item === null ? [null] : item?.type ? [clean(item)].filter(Boolean) : [item]);
    } else out[key] = value?.type ? clean(value) : value;
  }
  if (node.type === 'ObjectPattern' && node.typeAnnotation) {
    const members = patternMembers(node.typeAnnotation);
    for (const item of out.properties) {
      const value = item.value?.type === 'AssignmentPattern' ? item.value.left : item.value;
      if (value?.type === 'Identifier' && !item.computed && Object.hasOwn(members, item.key?.name)) value.declared = members[item.key.name];
    }
  }
  if (isFunction(node)) { const declared = declaredName(node.returnType); if (declared) out.declared = declared; }
  if (node.type === 'PropertyDefinition') { const declared = declaredName(node.typeAnnotation); if (declared) out.declared = declared; }
  // constructor(private store: Store) also stores it: this.store = store.
  if (fields.length && out.body?.type === 'BlockStatement') out.body.body.unshift(...fields.map(field => ({ type: 'ExpressionStatement', loc: field.loc, expression: {
    type: 'AssignmentExpression', operator: '=', loc: field.loc, right: identifier(field.name, field.loc),
    left: { type: 'MemberExpression', computed: false, object: { type: 'ThisExpression', loc: field.loc }, property: identifier(field.name, field.loc), loc: field.loc } } })));
  if (node.type === 'VariableDeclarator') out.init = unwrapped(out.init) ?? out.init;
  if (node.type === 'ExportDefaultDeclaration') { out.declaration = unwrapped(out.declaration, true) ?? out.declaration; if (!out.declaration) return null; }
  if (node.type === 'ExportNamedDeclaration' && node.declaration && !out.declaration) return null;
  return out;
}

export function parseTyped(text, path) {
  const typescript = /\.[cm]?tsx?$/i.test(path), jsx = !/\.[cm]?ts$/i.test(path);
  const { program } = parse(text, { sourceType: 'unambiguous', errorRecovery: true, attachComment: false, createImportExpressions: true, allowReturnOutsideFunction: true,
    plugins: [['estree', { classFeatures: true }], 'decorators-legacy', ...(typescript ? [['typescript', { dts: /\.d\.[cm]?ts$/i.test(path) }]] : []), ...(jsx ? ['jsx'] : [])] });
  shapes = declaredTypes(program.body);
  return { type: 'Program', loc: program.loc, body: statements(program.body), typeNames: new Set(shapes.keys()) };
}
