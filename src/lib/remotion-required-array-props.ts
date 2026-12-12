import { parse } from '@babel/parser';
import traverse, { type NodePath } from '@babel/traverse';
import { normalizeRemotionScopeDeclarations, pickRemotionComponentName } from './remotion-code-normalization';

export class MissingCompositionArrayPropsError extends Error {}

/**
 * Follow only eager JSX and simple, straight-line statements in the root.
 * Expressions in branches, short-circuiting operators, callbacks and later
 * statements after an early-return guard are outside the check.
 */
function isUnconditional(call: NodePath, component: NodePath): boolean {
  let child = call;
  for (let parent = child.parentPath; parent; parent = child.parentPath) {
    if (parent === component) return child.key === 'body';
    if (parent.isBlockStatement() && parent.parentPath === component) {
      const statements = parent.get('body');
      return statements.slice(0, Number(child.key)).every(statement =>
        statement.isVariableDeclaration() || statement.isExpressionStatement()
        || statement.isFunctionDeclaration() || statement.isEmptyStatement(),
      );
    }
    if (
      parent.isJSXElement() || parent.isJSXFragment() || parent.isJSXExpressionContainer()
      || parent.isJSXAttribute() || parent.isJSXOpeningElement()
      || parent.isReturnStatement() || parent.isExpressionStatement()
      || parent.isVariableDeclarator() && child.key === 'init'
      || parent.isVariableDeclaration()
    ) {
      child = parent;
      continue;
    }
    return false;
  }
  return false;
}

export function missingCompositionArrayProps(
  code: string,
  props?: Record<string, unknown>,
): string | null {
  if (typeof code !== 'string' || !code.includes('map')) return null;

  const source = normalizeRemotionScopeDeclarations(code);
  const missing = new Set<string>();
  try {
    const ast = parse(source, { sourceType: 'unambiguous', plugins: ['jsx', 'typescript'] });
    traverse(ast, {
      Program(program) {
        const globals = program.scope.globals;
        if (globals.module || globals.exports || globals.arguments || globals.eval
          || program.scope.getOwnBinding('module') || program.scope.getOwnBinding('exports')) return;

        const statements = program.get('body');
        if (statements.some(statement => statement.isExportNamedDeclaration() && statement.node.specifiers.some(specifier => {
          const exported = specifier.exported;
          return exported.type === 'Identifier' ? exported.name === 'default' : exported.value === 'default';
        }))) return;

        const defaultExport = statements.find(statement => statement.isExportDefaultDeclaration());
        let component: NodePath | undefined = defaultExport?.get('declaration');
        let name: string | undefined;
        if (!component) name = pickRemotionComponentName(source);
        if (component?.isIdentifier()) name = component.node.name;
        if (component?.isFunctionDeclaration()) name = component.node.id?.name;
        if (name) {
          const binding = program.scope.getBinding(name);
          // A reference can assign defaultProps, alias the component, or select
          // a different entrypoint. Leave these cases to the renderer.
          if (!binding?.constant || binding.referencePaths.some(reference =>
            reference !== defaultExport && reference !== component
            && !reference.isExportNamedDeclaration(),
          )) return;
          const declaration = binding.path.isVariableDeclarator() ? binding.path.get('init') : binding.path;
          if (!declaration.isFunction()) return;
          component = declaration;
        }
        if (!component?.isFunction()) return;
        const [parameter] = component.node.params;
        if (component.node.params.length !== 1 || parameter?.type !== 'Identifier') return;
        const binding = component.scope.getOwnBinding(parameter.name);
        if (!binding?.constant) return;

        const eagerMaps = new Set<string>();
        const otherUses = new Set<string>();
        for (const reference of binding.referencePaths) {
          const member = reference.parentPath;
          if (
            (!member?.isMemberExpression() && !member?.isOptionalMemberExpression())
            || reference.key !== 'object' || member.node.computed || member.node.property.type !== 'Identifier'
          ) return; // The props object may escape or be populated through a dynamic key.

          const key = member.node.property.name;
          if (key in Object.prototype) return;
          if (props?.[key] !== undefined) continue;
          const method = member.parentPath;
          const call = method.parentPath;
          if (
            !member.isMemberExpression() || !method.isMemberExpression() || member.key !== 'object'
            || method.node.computed || method.node.property.type !== 'Identifier' || method.node.property.name !== 'map'
            || !call?.isCallExpression() || method.key !== 'callee'
          ) {
            otherUses.add(key); // May be a fallback, guard or write to this property.
            continue;
          }
          if (isUnconditional(call, component)) eagerMaps.add(key);
        }
        for (const key of eagerMaps) {
          if (!otherUses.has(key)) missing.add(key);
        }
      },
    });
  } catch {
    // Syntax and unfamiliar source constructs are handled by existing checks.
    return null;
  }

  if (missing.size === 0) return null;
  const fields = [...missing].map(key => `"${key}"`).join(', ');
  return `Composition is missing required array data for ${fields}. The root component calls .map() on these props without a guard. Add the intended array data to the composition's top-level props (preserving any captions or other items), or make the rendering conditional if the data is intentionally optional.`;
}
