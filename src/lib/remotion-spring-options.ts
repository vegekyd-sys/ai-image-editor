import { parse } from '@babel/parser';
import traverse, { type Scope } from '@babel/traverse';
import * as t from '@babel/types';
import { normalizeRemotionScopeDeclarations } from './remotion-code-normalization';

export class InvalidRemotionSpringOptionsError extends Error {}

function isRemotionRequire(node: t.Node | null | undefined, scope: Scope): boolean {
  return t.isCallExpression(node)
    && t.isIdentifier(node.callee, { name: 'require' })
    && !scope.getBinding('require')
    && node.arguments.length === 1
    && t.isStringLiteral(node.arguments[0], { value: 'remotion' });
}

function isWindowRemotion(node: t.Node | null | undefined, scope: Scope): boolean {
  return t.isMemberExpression(node) && !node.computed
    && t.isIdentifier(node.object, { name: 'window' }) && !scope.getBinding('window')
    && t.isIdentifier(node.property, { name: 'Remotion' });
}

function isRemotionNamespace(node: t.Node, scope: Scope): boolean {
  if (isWindowRemotion(node, scope) || isRemotionRequire(node, scope)) return true;
  if (!t.isIdentifier(node)) return false;
  const binding = scope.getBinding(node.name);
  if (!binding) return node.name === 'Remotion';
  const { path } = binding;
  if (path.isImportNamespaceSpecifier() || path.isImportDefaultSpecifier()) {
    return path.parentPath.isImportDeclaration() && path.parentPath.node.source.value === 'remotion';
  }
  return binding.constant && path.isVariableDeclarator() && t.isIdentifier(path.node.id)
    && (isRemotionRequire(path.node.init, path.scope)
      || (node.name === 'Remotion' && isWindowRemotion(path.node.init, path.scope)));
}

function isRemotionIdentifier(local: string, name: string, scope: Scope, code: string): boolean {
  const binding = scope.getBinding(local);
  if (!binding) return local === name;
  if (!binding.constant) return false;
  const { path } = binding;
  if (path.isImportSpecifier()) {
    return path.parentPath.isImportDeclaration() && path.parentPath.node.source.value === 'remotion'
      && t.isIdentifier(path.node.imported, { name });
  }
  if (!path.isVariableDeclarator() || !t.isObjectPattern(path.node.id)) return false;
  if (isRemotionRequire(path.node.init, path.scope)) {
    return path.node.id.properties.some(prop => t.isObjectProperty(prop) && !prop.computed
      && t.isIdentifier(prop.key, { name }) && t.isIdentifier(prop.value, { name: local }));
  }
  // Legacy standalone destructuring is removed by the evaluator. Only the
  // original injected names survive that normalization, never local aliases.
  const declaration = path.parentPath.node;
  if (local !== name || !path.node.init || !isRemotionNamespace(path.node.init, path.scope)
      || declaration.start == null || declaration.end == null) return false;
  const lineStart = code.lastIndexOf('\n', declaration.start - 1) + 1;
  const nextLine = code.indexOf('\n', declaration.end);
  const lineEnd = nextLine === -1 ? code.length : nextLine;
  return normalizeRemotionScopeDeclarations(code.slice(lineStart, lineEnd)) === '';
}

function isRemotionCall(callee: t.Node, name: string, scope: Scope, code: string): boolean {
  if (t.isIdentifier(callee)) return isRemotionIdentifier(callee.name, name, scope, code);
  if (!t.isMemberExpression(callee) || callee.computed || !t.isIdentifier(callee.property, { name })
      || !isRemotionNamespace(callee.object, scope)) return false;
  // The runtime flattens Remotion.* and window.Remotion.* to bare names.
  if (t.isIdentifier(callee.object, { name: 'Remotion' }) || isWindowRemotion(callee.object, scope)) {
    return isRemotionIdentifier(name, name, scope, code);
  }
  return true;
}

function springOptionsProblem(arg: t.Node | undefined, scope: Scope, code: string): string | null {
  if (!arg || t.isNullLiteral(arg)) return 'no options object was supplied';
  if (t.isObjectExpression(arg)) {
    const keys = new Set<string>();
    for (const prop of arg.properties) {
      if (t.isSpreadElement(prop) || prop.computed) return null;
      const key = t.isIdentifier(prop.key) ? prop.key.name : t.isStringLiteral(prop.key) ? prop.key.value : '';
      if (key === '__proto__') return null;
      keys.add(key);
    }
    const missing = ['frame', 'fps'].filter(key => !keys.has(key));
    return missing.length ? `the options object is missing ${missing.join(' and ')}` : null;
  }

  let value: t.Node | null | undefined = arg;
  let valueScope = scope;
  if (t.isIdentifier(arg)) {
    const binding = scope.getBinding(arg.name);
    if (binding?.kind !== 'const' || !binding.constant || !binding.path.isVariableDeclarator()
        || !t.isIdentifier(binding.path.node.id)) return null;
    value = binding.path.node.init;
    valueScope = binding.path.scope;
  }
  if (t.isNumericLiteral(value) || t.isStringLiteral(value) || t.isBooleanLiteral(value)
      || (t.isCallExpression(value) && isRemotionCall(value.callee, 'useCurrentFrame', valueScope, code))) {
    return 'a positional value cannot supply frame and fps';
  }
  return null;
}

/** Check authored bindings and the first argument Remotion actually consumes. */
export function invalidRemotionSpringOptions(code: string): string[] {
  if (!/\bspring\b/.test(code)) return [];
  let ast: ReturnType<typeof parse>;
  try {
    ast = parse(code, { sourceType: 'unambiguous', plugins: ['jsx', 'typescript'] });
  } catch {
    // Composition syntax is checked separately.
    return [];
  }
  const diagnostics: string[] = [];
  traverse(ast, {
    CallExpression({ node, scope }) {
      if (!isRemotionCall(node.callee, 'spring', scope, code)) return;
      const problem = springOptionsProblem(node.arguments[0], scope, code);
      if (!problem) return;
      const at = node.loc ? ` at line ${node.loc.start.line}` : '';
      diagnostics.push(`Remotion spring()${at}: ${problem}. Use one options object, e.g. spring({ frame, fps, delay, config: { damping } }). Keep the intended frame, fps and delay, and put physics settings such as damping inside config.`);
    },
  });
  return [...new Set(diagnostics)];
}
