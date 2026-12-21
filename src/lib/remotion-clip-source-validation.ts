import { parse } from '@babel/parser';
import traverse, { type NodePath } from '@babel/traverse';
import * as t from '@babel/types';

const CLIP_ALIAS = /^[a-z]\d+$/i;
const VIDEO_COMPONENTS = new Set(['Video', 'OffthreadVideo', 'Html5Video']);

export class UnboundRemotionClipSourceError extends Error {}

/** Find literal clip aliases passed directly to a Remotion video by a clip map. */
export function findUnboundRemotionClipSources(code: string): string[] {
  if (!/\bsrc['"]?\s*:\s*['"][a-z]\d+['"]/i.test(code)) return [];

  let ast: ReturnType<typeof parse>;
  try {
    ast = parse(code, { sourceType: 'unambiguous', plugins: ['jsx', 'typescript'], allowReturnOutsideFunction: true });
  } catch {
    return []; // The composition compiler reports syntax errors separately.
  }

  const missing = new Set<string>();
  traverse(ast, {
    JSXOpeningElement(path) {
      if (!t.isJSXIdentifier(path.node.name) || !VIDEO_COMPONENTS.has(path.node.name.name)) return;
      const src = path.node.attributes.find(attr => t.isJSXAttribute(attr) && t.isJSXIdentifier(attr.name, { name: 'src' }));
      if (!t.isJSXAttribute(src) || !t.isJSXExpressionContainer(src.value)) return;
      const value = src.value.expression;
      if (!t.isMemberExpression(value) || value.computed || !t.isIdentifier(value.property, { name: 'src' }) || !t.isIdentifier(value.object)) return;

      const clips = findMappedClips(path, value.object.name);
      if (!clips) return;
      for (const item of clips.node.elements) {
        if (!t.isObjectExpression(item)) continue;
        const source = effectiveSource(item, clips.scope);
        if (t.isStringLiteral(source) && CLIP_ALIAS.test(source.value)) missing.add(source.value);
      }
    },
  });
  return [...missing];
}

function findMappedClips(path: NodePath<t.JSXOpeningElement>, parameter: string): NodePath<t.ArrayExpression> | undefined {
  const binding = path.scope.getBinding(parameter);
  if (binding?.kind !== 'param') return;
  const callback = binding.scope.path;
  if (!callback.isArrowFunctionExpression() && !callback.isFunctionExpression()) return;
  if (!t.isIdentifier(callback.node.params[0], { name: parameter })) return;
  const call = callback.parentPath;
  if (!call?.isCallExpression() || call.node.arguments[0] !== callback.node) return;
  const callee = call.node.callee;
  if (!t.isMemberExpression(callee) || callee.computed || !t.isIdentifier(callee.property, { name: 'map' })) return;
  const calleePath = call.get('callee');
  if (!calleePath.isMemberExpression()) return;
  const receiver = calleePath.get('object');
  if (receiver.isArrayExpression()) return receiver;
  if (!t.isIdentifier(callee.object)) return;

  const array = call.scope.getBinding(callee.object.name);
  if (!array?.constant || !array.path.isVariableDeclarator()) return;
  // Ignore clip collections that can be mutated or passed to unknown functions.
  if (array.referencePaths.some(reference => {
    const member = reference.parentPath;
    return !member?.isMemberExpression() || member.node.object !== reference.node
      || !t.isIdentifier(member.node.property, { name: 'map' })
      || !member.parentPath?.isCallExpression() || member.parentPath.node.callee !== member.node;
  })) return;
  const initializer = array.path.get('init');
  if (initializer.isArrayExpression() && !initializer.node.elements.some(element => t.isSpreadElement(element))) return initializer;
}

// Walk in reverse because a later spread can overwrite an earlier src.
// An unknown write stops the check instead of treating an earlier alias as final.
function effectiveSource(object: t.ObjectExpression, scope: NodePath['scope'], inspectSpread = true): t.Node | undefined {
  for (const property of [...object.properties].reverse()) {
    if (t.isSpreadElement(property)) {
      const spread = inspectSpread && indexedLiteralObject(property.argument, scope);
      if (!spread) return property;
      const source = effectiveSource(spread.node, spread.scope, false);
      if (source) return source;
      continue;
    }
    if (property.computed) return property;
    if (t.isIdentifier(property.key, { name: 'src' }) || t.isStringLiteral(property.key, { value: 'src' })) {
      return t.isObjectProperty(property) ? property.value : property;
    }
  }
}

function indexedLiteralObject(node: t.Expression, scope: NodePath['scope']): NodePath<t.ObjectExpression> | undefined {
  if (!t.isMemberExpression(node) || !node.computed || !t.isIdentifier(node.object) || !t.isNumericLiteral(node.property)) return;
  const array = scope.getBinding(node.object.name);
  if (!array?.constant || !array.path.isVariableDeclarator()) return;
  if (array.referencePaths.some(reference => {
    const member = reference.parentPath;
    return !member?.isMemberExpression() || member.node.object !== reference.node
      || !member.node.computed || !t.isNumericLiteral(member.node.property) || !member.parentPath?.isSpreadElement();
  })) return;
  const initializer = array.path.get('init');
  if (!initializer.isArrayExpression()) return;
  const item = initializer.get('elements')[node.property.value];
  // A preceding array spread changes which runtime item that index selects.
  if (item?.isObjectExpression() && !initializer.node.elements.slice(0, node.property.value).some(element => t.isSpreadElement(element))) return item;
}

export function unboundRemotionClipSourceMessage(code: string): string | null {
  const missing = findUnboundRemotionClipSources(code);
  if (!missing.length) return null;
  return `Composition has video clips with unbound sources (${missing.join(', ')}). Bind each clip to its original video using the corresponding <<<media_N>>> marker or a readable HTTPS URL, then preview and export again.`;
}
