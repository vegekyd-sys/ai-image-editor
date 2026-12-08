import { parse } from '@babel/parser'
import traverse, { type NodePath } from '@babel/traverse'
import type { Node } from '@babel/types'
import { compositionAudioMarkerPattern, resolveCompositionAudioMarker, type ResolvableAudioReference } from './audio-reference-resolver'

const audioComponents = new Set(['Audio', 'Html5Audio'])

function nameOf(node: Node): string | undefined {
  if (node.type === 'Identifier' || node.type === 'JSXIdentifier') return node.name
  if (node.type === 'StringLiteral') return node.value
}

function isNamespace(node: Node, path: NodePath, globalName: string, moduleName: string): boolean {
  if (node.type !== 'Identifier' && node.type !== 'JSXIdentifier') return false
  const binding = path.scope.getBinding(node.name)
  if (!binding) return node.name === globalName
  const source = binding.path.parentPath
  return binding.constant && (binding.path.isImportNamespaceSpecifier() || binding.path.isImportDefaultSpecifier())
    && !!source && source.isImportDeclaration() && source.node.source.value === moduleName
}

function isAudio(node: Node, path: NodePath): boolean {
  if (node.type === 'JSXMemberExpression' || (node.type === 'MemberExpression' && !node.computed)) {
    return audioComponents.has(nameOf(node.property) ?? '') && isNamespace(node.object, path, 'Remotion', 'remotion')
  }
  if (node.type !== 'Identifier' && node.type !== 'JSXIdentifier') return false
  const binding = path.scope.getBinding(node.name)
  if (!binding) return audioComponents.has(node.name)
  if (!binding.constant) return false
  if (binding.path.isImportSpecifier()) {
    const source = binding.path.parentPath
    return audioComponents.has(nameOf(binding.path.node.imported) ?? '')
      && source.isImportDeclaration() && ['remotion', '@remotion/media'].includes(source.node.source.value)
  }
  if (binding.kind !== 'const' || !binding.path.isVariableDeclarator()) return false
  const { id, init } = binding.path.node
  return id.type === 'ObjectPattern' && !!init && isNamespace(init, binding.path, 'Remotion', 'remotion')
    && id.properties.some(prop => prop.type === 'ObjectProperty' && !prop.computed
      && audioComponents.has(nameOf(prop.key) ?? '') && prop.value.type === 'Identifier' && prop.value.name === node.name)
}

function constInitializer(node: Node, path: NodePath) {
  if (node.type !== 'Identifier') return
  const binding = path.scope.getBinding(node.name)
  if (binding?.kind === 'const' && binding.constant && binding.path.isVariableDeclarator()
    && binding.path.node.id.type === 'Identifier'
    && binding.path.node.end != null && node.start != null && binding.path.node.end < node.start) {
    return { node: binding.path.node.init, path: binding.path }
  }
}

function staticString(node: Node, path: NodePath): string | undefined {
  if (node.type === 'StringLiteral') return node.value
  if (node.type === 'TemplateLiteral' && !node.expressions.length) return node.quasis[0]?.value.cooked ?? undefined
  const init = constInitializer(node, path)
  if (init?.node) return staticString(init.node, init.path)
}

function isCreateElement(node: Node, path: NodePath): boolean {
  if (node.type === 'MemberExpression' && !node.computed && nameOf(node.property) === 'createElement') {
    return isNamespace(node.object, path, 'React', 'react')
  }
  const init = constInitializer(node, path)
  return init?.node ? isCreateElement(init.node, init.path) : false
}

function audioMarkerSites(code: string) {
  const sites: Array<{ start: number; end: number; marker: string; jsxLiteral: boolean }> = []
  if (!/<<<audio_/i.test(code)) return sites
  let tree
  try {
    tree = parse(code, { sourceType: 'unambiguous', plugins: ['jsx', 'typescript'], allowReturnOutsideFunction: true })
  } catch {
    return sites
  }
  function record(node: Node, path: NodePath, jsxLiteral = false) {
    const marker = staticString(node, path)
    if (marker && compositionAudioMarkerPattern.test(marker) && node.start != null && node.end != null) {
      sites.push({ start: node.start, end: node.end, marker, jsxLiteral })
    }
  }
  traverse(tree, {
    JSXOpeningElement(path) {
      if (!isAudio(path.node.name, path)) return
      // A later spread or src can overwrite the source.
      const src = path.node.attributes.findLast(attr => attr.type === 'JSXSpreadAttribute' || nameOf(attr.name) === 'src')
      if (src?.type !== 'JSXAttribute' || !src.value) return
      if (src.value.type === 'StringLiteral') record(src.value, path, true)
      if (src.value.type === 'JSXExpressionContainer') record(src.value.expression, path)
    },
    CallExpression(path) {
      const [component, props] = path.node.arguments
      if (props?.type !== 'ObjectExpression' || !isCreateElement(path.node.callee, path) || !isAudio(component, path)) return
      const src = props.properties.findLast(prop => prop.type === 'SpreadElement'
        || (prop.computed && prop.key.type !== 'StringLiteral') || nameOf(prop.key) === 'src')
      if (src?.type === 'ObjectProperty' && (!src.computed || src.key.type === 'StringLiteral') && nameOf(src.key) === 'src') {
        record(src.value, path)
      }
    },
  })
  return sites
}

/**
 * Rewrite only the source use. A const holding the same marker may also be
 * rendered as text or used by unrelated code. A patch may use a different
 * Audio Index, so leave labels already present in its base alone.
 */
export function bindCompositionAudioMarkers(
  code: string,
  attachments: ResolvableAudioReference[] | undefined,
  baseCode?: string,
): string {
  if (!attachments?.length || code === baseCode) return code
  const sites = audioMarkerSites(code)
  if (!sites.length) return code
  const inherited = baseCode?.toLowerCase()
  for (const { start, end, marker, jsxLiteral } of sites.sort((a, b) => b.start - a.start)) {
    if (inherited?.includes(marker.toLowerCase())) continue
    const ref = resolveCompositionAudioMarker(marker, attachments)
    if (ref === marker) continue
    const literal = JSON.stringify(ref)
    code = code.slice(0, start) + (jsxLiteral ? `{${literal}}` : literal) + code.slice(end)
  }
  return code
}
