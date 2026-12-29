import { parse } from '@babel/parser';
import traverse, { type NodePath } from '@babel/traverse';
import type * as t from '@babel/types';

export class CompositionVideoSourceError extends Error {}

/** A const binding alone doesn't prevent push, writes through an alias, etc.
 * Require this read to be the array's only use, and a statically known length. */
function literalArray(path: NodePath, id: t.Identifier) {
  const binding = path.scope.getBinding(id.name);
  if (binding?.kind !== 'const' || !binding.constant || !binding.path.isVariableDeclarator()
    || binding.path.node.id !== binding.identifier || binding.referencePaths.length !== 1
    || binding.referencePaths[0].node !== id) return;
  const init = binding.path.node.init;
  if (init?.type === 'ArrayExpression' && init.elements.every(e => e && e.type !== 'SpreadElement')) {
    return init.elements;
  }
}

function tag(element: t.JSXElement) {
  const name = element.openingElement.name;
  return name.type === 'JSXIdentifier' ? name.name : '';
}

function attribute(element: t.JSXElement, name: string) {
  const attrs = element.openingElement.attributes;
  if (attrs.some(a => a.type === 'JSXSpreadAttribute')) return;
  const matches = attrs.filter(a => a.type === 'JSXAttribute' && a.name.name === name);
  const value = matches.length === 1 && matches[0].type === 'JSXAttribute' && matches[0].value;
  return value && value.type === 'JSXExpressionContainer' ? value.expression : undefined;
}

// Only follow direct returns through transparent containers. A guard, a custom
// parent, an inner Sequence, etc. may legitimately suppress the missing item.
function returned(path: NodePath<t.FunctionDeclaration | t.ArrowFunctionExpression>) {
  const body = path.node.body;
  if (body.type !== 'BlockStatement') return body;
  const last = body.body.at(-1);
  if (last?.type === 'ReturnStatement' && body.body.slice(0, -1).every(s => s.type === 'VariableDeclaration')) {
    return last.argument;
  }
}

function videoConsumer(path: NodePath, element: t.JSXElement): boolean {
  const name = tag(element);
  const binding = path.scope.getBinding(name);
  if (name === 'Video') return !binding;
  if (!/^[A-Z]/.test(name) || !binding?.constant || !binding.path.isFunctionDeclaration()
    || binding.referencePaths.some(ref => !ref.isJSXIdentifier())) return false;
  const fn = binding.path;
  const param = fn.node.params[0];
  if (param?.type !== 'ObjectPattern' || fn.scope.hasBinding('Video') || fn.scope.hasBinding('AbsoluteFill')) return false;
  const src = param.properties.find(p => p.type === 'ObjectProperty' && !p.computed
    && p.key.type === 'Identifier' && p.key.name === 'src');
  if (src?.type !== 'ObjectProperty' || src.value.type !== 'Identifier') return false;
  const source = src.value;
  if (!fn.scope.getBinding(source.name)?.constant) return false;
  const root = returned(fn);
  if (root?.type !== 'JSXElement') return false;
  const children = tag(root) === 'AbsoluteFill' ? root.children : [root];
  return children.some(child => {
    if (child.type !== 'JSXElement' || tag(child) !== 'Video') return false;
    const value = attribute(child, 'src');
    return value?.type === 'Identifier' && value.name === source.name;
  });
}

function frameValue(expr: t.Node | undefined, item: string, shot: t.ObjectExpression) {
  if (expr?.type === 'NumericLiteral') return expr.value;
  if (expr?.type !== 'MemberExpression' || expr.computed || expr.object.type !== 'Identifier'
    || expr.object.name !== item || expr.property.type !== 'Identifier') return;
  const name = expr.property.name;
  const fields = shot.properties.filter(p => p.type === 'ObjectProperty' &&
    (p.key.type === 'Identifier' ? p.key.name === name : p.key.type === 'StringLiteral' && p.key.value === name));
  const field = fields[0];
  if (fields.length === 1 && field.type === 'ObjectProperty' && field.value.type === 'NumericLiteral') return field.value.value;
}

function mapError(path: NodePath<t.CallExpression>, frames: number) {
  const { callee } = path.node;
  if (callee.type !== 'MemberExpression' || callee.computed || callee.property.type !== 'Identifier'
    || callee.property.name !== 'map' || callee.object.type !== 'Identifier') return;
  const container = path.parentPath;
  const root = container.parentPath;
  const fn = path.getFunctionParent();
  if (!container.isJSXExpressionContainer() || !root?.isJSXElement() || tag(root.node) !== 'AbsoluteFill'
    || !fn?.isFunctionDeclaration() || !fn.parentPath.isProgram() || fn.node.id?.name !== 'Composition'
    || !fn.parentPath.scope.getBinding('Composition')?.constant || returned(fn) !== root.node
    || path.scope.hasBinding('AbsoluteFill')) return;
  const rows = literalArray(path, callee.object);
  const callback = path.get('arguments')[0];
  if (!rows || !callback?.isArrowFunctionExpression() || callback.node.params.length !== 2) return;
  const [item, index] = callback.node.params;
  const sequence = callback.node.body;
  if (item.type !== 'Identifier' || index.type !== 'Identifier' || sequence.type !== 'JSXElement'
    || tag(sequence) !== 'Sequence' || callback.scope.hasBinding('Sequence')
    || !callback.scope.getBinding(index.name)?.constant) return;
  const rowBinding = callback.scope.getBinding(item.name);
  if (!rowBinding?.constant || rowBinding.referencePaths.some(ref =>
    !ref.parentPath?.isMemberExpression() || ref.parentPath.node.object !== ref.node
    || !ref.parentPath.parentPath.isJSXExpressionContainer())) return;
  const from = attribute(sequence, 'from');
  const duration = attribute(sequence, 'durationInFrames');
  for (const child of sequence.children) {
    if (child.type !== 'JSXElement') continue;
    const read = attribute(child, 'src');
    if (read?.type !== 'MemberExpression' || !read.computed || read.object.type !== 'Identifier'
      || read.property.type !== 'Identifier' || read.property.name !== index.name) continue;
    const sources = literalArray(callback, read.object);
    if (!sources || sources.length >= rows.length || !videoConsumer(callback, child)) continue;
    for (let i = sources.length; i < rows.length; i++) {
      const shot = rows[i];
      if (shot?.type !== 'ObjectExpression' || shot.properties.some(p => p.type !== 'ObjectProperty' || p.computed)) continue;
      const start = frameValue(from, item.name, shot);
      const length = frameValue(duration, item.name, shot);
      if (start === undefined || length === undefined || !Number.isSafeInteger(start) || !Number.isSafeInteger(length)
        || start >= frames || length <= 0 || start + length <= 0) continue;
      return `Composition video source missing: ${callee.object.name}[${i}] at frame ${start} reads ${read.object.name}[${i}], but ${read.object.name} has only ${sources.length} entries. Restore the matching existing video in the source array and recheck the composition. Keep all shots.`;
    }
  }
}

/** Check authored JSX only. Never evaluate generated code or infer a replacement URL. */
export function validateMappedVideoSources(code: string, animation?: { fps?: number; durationInSeconds?: number }) {
  const frames = Math.round((animation?.fps ?? 30) * (animation?.durationInSeconds ?? 0));
  if (typeof code !== 'string' || !Number.isSafeInteger(frames) || frames <= 0 || !/\bVideo\b/.test(code) || !code.includes('map')) return null;
  try {
    const ast = parse(code, { sourceType: 'unambiguous', plugins: ['jsx', 'typescript'] });
    if (ast.program.sourceType === 'module' || /\b(?:module|exports)\s*[.[]/.test(code)) return null;
    let error: string | null = null;
    traverse(ast, {
      CallExpression(path) {
        error = mapError(path, frames) ?? null;
        if (error) path.stop();
      },
    });
    return error;
  } catch {
    return null;
  }
}
