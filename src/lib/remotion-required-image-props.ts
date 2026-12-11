import { parse } from '@babel/parser';
import traverse, { type Binding, type NodePath } from '@babel/traverse';
import * as t from '@babel/types';
import { normalizeRemotionScopeDeclarations, pickRemotionComponentName } from './remotion-code-normalization';

export class MissingCompositionImagePropsError extends Error {}

type Component = t.FunctionDeclaration | t.FunctionExpression | t.ArrowFunctionExpression;

function asComponent(path: NodePath<t.Node | null | undefined> | undefined): NodePath<Component> | undefined {
  if (path?.isVariableDeclarator()) return asComponent(path.get('init'));
  if (path?.isFunctionDeclaration() || path?.isFunctionExpression() || path?.isArrowFunctionExpression()) {
    return path;
  }
}

function localComponent(binding: Binding | undefined): NodePath<Component> | undefined {
  if (!binding?.constant || binding.referencePaths.some(use =>
    !use.isExportNamedDeclaration() && !use.isExportDefaultDeclaration()
    && !use.parentPath?.isExportDefaultDeclaration()
    && !use.parentPath?.isJSXOpeningElement() && !use.parentPath?.isJSXClosingElement(),
  )) return; // A reference could set defaultProps or change how the component is called.
  return asComponent(binding.path);
}

function returnedJsx(component: NodePath<Component>): NodePath | undefined {
  const body = component.get('body');
  if (!body.isBlockStatement()) return body;
  const statements = body.get('body');
  const last = statements.at(-1);
  // Control flow before the return can intentionally skip rendering.
  if (last?.isReturnStatement() && statements.slice(0, -1).every(statement =>
    statement.isVariableDeclaration() || statement.isFunctionDeclaration() || statement.isEmptyStatement(),
  )) {
    const argument = last.get('argument');
    if (argument.isExpression()) return argument;
  }
}

function parameterKey(expression: NodePath | undefined, component: NodePath<Component>): string | undefined {
  if (!expression) return;
  const parameter = component.node.params[0];
  if (t.isIdentifier(parameter) && expression.isMemberExpression() && !expression.node.computed) {
    const { object, property } = expression.node;
    if (!t.isIdentifier(object, { name: parameter.name }) || !t.isIdentifier(property)) return;
    const binding = component.scope.getOwnBinding(parameter.name);
    if (!binding?.constant || binding !== expression.scope.getBinding(object.name)) return;
    if (binding.referencePaths.some(use => {
      const member = use.parentPath;
      if (!member?.isMemberExpression() && !member?.isOptionalMemberExpression()) return true;
      // The object cannot escape and the relevant field must be read-only.
      if (use.key !== 'object') return true;
      if (!member.node.computed && !t.isIdentifier(member.node.property, { name: property.name })) return false;
      return !member.isReferenced() || member.parentPath?.isUpdateExpression()
        || member.parentPath?.isUnaryExpression({ operator: 'delete' });
    })) return;
    return property.name;
  }
  if (!t.isObjectPattern(parameter) || !expression.isIdentifier()) return;
  const field = parameter.properties.find(prop =>
    t.isObjectProperty(prop) && !prop.computed
    && t.isIdentifier(prop.key) && t.isIdentifier(prop.value, { name: expression.node.name }),
  );
  const binding = expression.scope.getBinding(expression.node.name);
  if (t.isObjectProperty(field) && t.isIdentifier(field.key) && binding?.constant
    && binding === component.scope.getOwnBinding(expression.node.name)) return field.key.name;
}

function jsxAttribute(opening: NodePath<t.JSXOpeningElement>, name: string) {
  return opening.get('attributes').reverse().find(attribute =>
    attribute.isJSXAttribute() && t.isJSXIdentifier(attribute.node.name, { name }),
  );
}

function attributeExpression(opening: NodePath<t.JSXOpeningElement>, name: string): NodePath | undefined {
  const attribute = jsxAttribute(opening, name);
  if (!attribute?.isJSXAttribute()) return;
  const value = attribute.get('value');
  if (value.isJSXExpressionContainer()) return value.get('expression');
}

function remotionTag(name: NodePath<t.JSXIdentifier>): string | undefined {
  const binding = name.scope.getBinding(name.node.name);
  if (!binding) return name.node.name; // Injected by DynamicDesign.
  if (binding.path.isImportSpecifier()
    && binding.path.parentPath?.isImportDeclaration()
    && binding.path.parentPath.node.source.value === 'remotion'
    && t.isIdentifier(binding.path.node.imported)) return binding.path.node.imported.name;
}

function* returnedElements(
  path: NodePath | undefined,
  props: Record<string, unknown> | undefined,
): Generator<NodePath<t.JSXOpeningElement>> {
  if (path?.isJSXExpressionContainer()) {
    yield* returnedElements(path.get('expression'), props);
    return;
  }
  if (path?.isJSXFragment()) {
    for (const child of path.get('children')) yield* returnedElements(child, props);
    return;
  }
  if (path?.isJSXElement()) {
    const opening = path.get('openingElement');
    const name = opening.get('name');
    if (!name.isJSXIdentifier() || opening.node.attributes.some(t.isJSXSpreadAttribute)) return;
    const layerState = props?._layerState as { deleted?: unknown } | undefined;
    const marker = jsxAttribute(opening, 'data-editable');
    if (marker?.isJSXAttribute()) {
      const id = marker.node.value;
      const deleted = layerState?.deleted;
      // The editable runtime can remove this subtree or supply a different src.
      if (Array.isArray(deleted) && (t.isStringLiteral(id) ? deleted.includes(id.value) : deleted.length)) return;
      if (jsxAttribute(opening, 'data-editable-provenance') && (t.isStringLiteral(id)
        ? typeof props?.[id.value] === 'string'
        : Object.values(props ?? {}).some(value => typeof value === 'string'))) return;
    }
    const tag = remotionTag(name);
    if (tag !== 'AbsoluteFill' && tag !== 'Sequence' && !/^[a-z]/.test(name.node.name)) {
      yield opening;
      return;
    }
    for (const child of path.get('children')) yield* returnedElements(child, props);
  }
}

function imageSourceKey(opening: NodePath<t.JSXOpeningElement>, owner: NodePath<Component>): string | undefined {
  const name = opening.get('name');
  if (name.isJSXIdentifier() && remotionTag(name) === 'Img') {
    return parameterKey(attributeExpression(opening, 'src'), owner);
  }
}

/** Check direct JSX prop reads and one local JSX wrapper in the returned tree. */
export function missingCompositionImageProps(
  code: string,
  props?: Record<string, unknown>,
): string | null {
  if (typeof code !== 'string' || !/\bImg\b/.test(code)) return null;
  const source = normalizeRemotionScopeDeclarations(code);
  const missing = new Set<string>();
  try {
    const ast = parse(source, { sourceType: 'unambiguous', plugins: ['jsx', 'typescript'] });
    traverse(ast, {
      Program(program) {
        const globals = program.scope.globals;
        if (globals.module || globals.exports || globals.eval
          || program.scope.getOwnBinding('module') || program.scope.getOwnBinding('exports')) return;

        const statements = program.get('body');
        if (statements.some(statement => statement.isExportNamedDeclaration() && statement.node.specifiers.some(specifier =>
          t.isExportSpecifier(specifier) && (t.isIdentifier(specifier.exported, { name: 'default' })
            || t.isStringLiteral(specifier.exported, { value: 'default' })),
        ))) return;
        const explicit = statements.find(statement => statement.isExportDefaultDeclaration());
        const declaration = explicit?.get('declaration');
        const name = declaration?.isIdentifier() ? declaration.node.name
          : declaration?.isFunctionDeclaration() ? declaration.node.id?.name
          : explicit ? undefined : pickRemotionComponentName(source);
        const root = name ? localComponent(program.scope.getBinding(name)) : asComponent(declaration);
        if (!root) return;

        const requireKey = (key: string | undefined) => {
          if (key && key !== 'key' && key !== 'ref' && !(key in Object.prototype) && !props?.[key]) missing.add(key);
        };
        for (const opening of returnedElements(returnedJsx(root), props)) {
          requireKey(imageSourceKey(opening, root));
          const name = opening.get('name');
          const wrapper = name.isJSXIdentifier()
            ? localComponent(name.scope.getBinding(name.node.name)) : undefined;
          if (!wrapper || wrapper === root) continue;
          for (const image of returnedElements(returnedJsx(wrapper), props)) {
            const input = imageSourceKey(image, wrapper);
            if (input) requireKey(parameterKey(attributeExpression(opening, input), root));
          }
        }
      },
    });
  } catch {
    return null; // The existing syntax and runtime checks handle unfamiliar source.
  }

  if (!missing.size) return null;
  const fields = [...missing].map(key => JSON.stringify(key)).join(', ');
  return `Composition is missing required image bindings for ${fields}. Add each intended image source to the composition's top-level props. In run_code, set composition.props using the matching <<<media_N>>> marker or the original image URL, then save and use the repaired design for publish or export.`;
}
