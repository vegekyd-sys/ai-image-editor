import { parse } from '@babel/parser';
import type { JSXAttribute, JSXElement, Node } from '@babel/types';
import type { DesignPayload } from '@/types';
import { DESIGN_LAYER_STATE_PROP, readDesignLayerState } from './design-layer-state';
import { isSvgCanvasDesign } from './svg-canvas-design';

type SvgPart = { id: string; label: string; parentId?: string; editableId?: string; node: JSXElement; jsxChild: boolean };

function attribute(node: JSXElement, name: string): JSXAttribute | undefined {
  return node.openingElement.attributes.find((attr): attr is JSXAttribute =>
    attr.type === 'JSXAttribute' && attr.name.type === 'JSXIdentifier' && attr.name.name === name);
}

function svgId(node: JSXElement) {
  const value = attribute(node, 'id')?.value;
  if (value?.type === 'StringLiteral') return value.value;
  if (value?.type !== 'JSXExpressionContainer') return undefined;
  const expr = value.expression;
  // The SVG importer scopes original IDs with a per-render React prefix.
  if (expr.type === 'BinaryExpression' && expr.operator === '+' && expr.left.type === 'Identifier'
    && expr.left.name === 'prefix' && expr.right.type === 'StringLiteral') return expr.right.value;
}

function scanParts(design: DesignPayload): SvgPart[] {
  if (!isSvgCanvasDesign(design) || design.animation) return [];
  const ast = parse(design.code, { sourceType: 'module', plugins: ['jsx'] });
  const declaration = ast.program.body.find(statement => statement.type === 'ExportDefaultDeclaration');
  const component = declaration?.declaration;
  if (component?.type !== 'FunctionDeclaration') return [];
  const layers = component.body.body.flatMap(statement => statement.type === 'VariableDeclaration' ? statement.declarations : [])
    .find(item => item.id.type === 'Identifier' && item.id.name === 'layers')?.init;
  if (layers?.type !== 'ArrayExpression') return [];

  const fields = design.editables ?? [];
  const deleted = new Set(readDesignLayerState(fields, design.props ?? {}).deleted);
  const parts: SvgPart[] = [];

  const walk = (node: Node, parentId?: string, jsxChild = false, wrappedId?: string) => {
    if (node.type === 'JSXExpressionContainer') {
      walk(node.expression, parentId, false, wrappedId);
      return;
    }
    if (node.type === 'LogicalExpression' && node.operator === '&&') {
      walk(node.right, parentId, false, wrappedId);
      return;
    }
    if (node.type === 'JSXFragment') {
      for (const child of node.children) walk(child, parentId, true, wrappedId);
      return;
    }
    if (node.type !== 'JSXElement' || node.openingElement.name.type !== 'JSXIdentifier'
      || node.openingElement.name.name !== 'g') return;

    const marker = attribute(node, 'data-editable')?.value;
    const field = marker?.type === 'StringLiteral' ? fields.find(item => item.id === marker.value) : undefined;
    if (field && (field.type !== 'image' || deleted.has(field.id))) return;
    const metadata = attribute(node, 'data-makaron-svg-sublayer')?.value;
    const promotedId = field && metadata?.type === 'JSXExpressionContainer' && metadata.expression.type === 'StringLiteral'
      ? metadata.expression.value
      : undefined;
    const id = promotedId ?? svgId(node);
    if (id?.startsWith('layer-') && id !== wrappedId && (parentId || field)
      && node.children.some(child => child.type === 'JSXElement' || child.type === 'JSXFragment')) {
      parts.push({ id, label: field?.label ?? id.slice(6).replace(/[-_]+/g, ' '), parentId, editableId: field?.id, node, jsxChild });
    }
    for (const child of node.children) walk(child, field?.id ?? parentId, true, promotedId);
  };

  for (const entry of layers.elements) {
    if (entry?.type !== 'ObjectExpression') continue;
    const draw = entry.properties.find(property => property.type === 'ObjectProperty'
      && property.key.type === 'Identifier' && property.key.name === 'draw');
    if (draw?.type === 'ObjectProperty' && draw.value.type === 'ArrowFunctionExpression') walk(draw.value.body);
  }

  // A provider ID should be unique. Do not offer an ambiguous target.
  const counts = new Map<string, number>();
  for (const { id } of parts) counts.set(id, (counts.get(id) ?? 0) + 1);
  return parts.filter(part => counts.get(part.id) === 1);
}

export function listSvgSublayers(design: DesignPayload) {
  return scanParts(design).map(({ id, label, parentId, editableId }) => ({
    id, label, parent: design.editables?.find(field => field.id === parentId)?.label, editable: !!editableId,
  }));
}

/** Add an editable boundary at the existing paint slot. The artwork, raster
 * bytes, stacking, and inherited transforms remain the same. */
export function separateSvgSublayer(design: DesignPayload, id: string, label?: string) {
  const parts = scanParts(design);
  const part = parts.find(item => item.id === id);
  if (!part) return null;
  if (part.editableId) return { design, fieldId: part.editableId, label: part.label, alreadyEditable: true as const };

  const fields = design.editables ?? [];
  const layerState = readDesignLayerState(fields, design.props ?? {});
  let index = fields.length + 1;
  while (fields.some(item => item.id === `svg_${index}`)) index++;
  const fieldId = `svg_${index}`;
  const name = label?.trim() || part.label;
  const { node } = part;
  if (node.start == null || node.end == null || !part.parentId) return null;

  // The wrapper uses the same editable transform convention as imported
  // objects, with the original node and any authored pose preserved inside.
  const source = design.code.slice(node.start, node.end);
  const expression = `!deleted.has("${fieldId}") && <g data-editable="${fieldId}" data-makaron-svg-sublayer={${JSON.stringify(id)}} style={{transformBox:"fill-box",transformOrigin:"center"}}>${source}</g>`;
  const wrapper = part.jsxChild ? `{${expression}}` : `(${expression})`;
  const code = design.code.slice(0, node.start) + wrapper + design.code.slice(node.end);
  const order = [...layerState.order];
  order.splice(order.indexOf(part.parentId) + 1, 0, fieldId);
  return {
    fieldId, label: name, alreadyEditable: false as const,
    design: {
      ...design, code,
      editables: [...fields, { id: fieldId, propKey: fieldId, type: 'image' as const, source: 'svg' as const, label: name }],
      props: { ...design.props, [DESIGN_LAYER_STATE_PROP]: { ...layerState, order } },
    },
  };
}
