import { parse } from '@babel/parser'
import traverse, { type Binding, type NodePath } from '@babel/traverse'
import type { CallExpression, ConditionalExpression, JSXOpeningElement, MemberExpression, Node, Program, StringLiteral } from '@babel/types'
import { normalizeRemotionScopeDeclarations, pickRemotionComponentName } from './remotion-code-normalization'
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
  return isModuleNamespace(binding, moduleName)
}

function isModuleNamespace(binding: Binding, moduleName: string): boolean {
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
    return { node: binding.path.node.init, path: binding.path, binding }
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

function memberName(node: MemberExpression): string | undefined {
  return node.computed && node.property.type !== 'StringLiteral' ? undefined : nameOf(node.property)
}

function isPropertyRead(path: NodePath<MemberExpression>): boolean {
  const parent = path.parentPath
  // Reject writes and uses that pass the row as a method receiver.
  return path.isReferenced()
    && !(parent.isObjectProperty() && parent.parentPath.isObjectPattern())
    && !parent.isUpdateExpression()
    && !parent.isUnaryExpression({ operator: 'delete' })
    && !parent.isForXStatement({ left: path.node })
    && !parent.isCallExpression({ callee: path.node })
    && !parent.isOptionalCallExpression({ callee: path.node })
    && !parent.isTaggedTemplateExpression({ tag: path.node })
    && !parent.isTSAsExpression() && !parent.isTSTypeAssertion()
    && !parent.isTSNonNullExpression() && !parent.isTSSatisfiesExpression() && !parent.isTSInstantiationExpression()
}

function staticPropertyRead(reference: NodePath) {
  const member = reference.parentPath
  if (!member?.isMemberExpression() || reference.key !== 'object') return
  const name = memberName(member.node)
  if (name != null && name !== '__proto__' && name !== 'constructor' && isPropertyRead(member)) return { name, node: member.node }
}

function isLocalObjectRead(reference: NodePath): boolean {
  return !!staticPropertyRead(reference) || reference.parentPath?.isBinaryExpression({ operator: '===' }) === true
}

function hasShadowedJSXFactory(path: NodePath): boolean {
  // The dynamic compiler uses classic JSX and can see a local React binding.
  const react = path.isJSXOpeningElement() && path.scope.getBinding('React')
  return !!react && !isModuleNamespace(react, 'react')
}

function localComponentProps(path: NodePath<JSXOpeningElement>) {
  const { name } = path.node
  if (name.type !== 'JSXIdentifier' || !/^[A-Z]/.test(name.name) || hasShadowedJSXFactory(path)) return
  const binding = path.scope.getBinding(name.name)
  if (!binding?.constant) return
  const fn = binding.kind === 'const' && binding.path.isVariableDeclarator() && binding.path.node.id.type === 'Identifier'
    ? binding.path.get('init') : binding.path
  if (!fn.isFunctionDeclaration() && !fn.isFunctionExpression() && !fn.isArrowFunctionExpression()) return
  const [param] = fn.node.params
  if (param?.type !== 'Identifier' || fn.node.params.length !== 1 || fn.node.generator || fn.node.async) return
  const props = fn.scope.getOwnBinding(param.name)
  if (props?.kind === 'param' && props.constant) return props
}

// Changing the caller's input affects every read of the same prop. Only follow
// direct audio reads, never a second forwarding layer or an escaped props object.
function directAudioProps(props: Binding, audioSourceReads: Set<Node>) {
  const names = new Set<string>()
  const excluded = new Set(['children', 'key', 'ref', '__self', '__source'])
  for (const ref of props.referencePaths) {
    const read = staticPropertyRead(ref)
    if (!read) return
    if (audioSourceReads.has(read.node)) names.add(read.name)
    else excluded.add(read.name)
  }
  for (const name of excluded) names.delete(name)
  return names
}

function mergedDefaults(node: CallExpression, path: NodePath) {
  const { callee, arguments: args } = node
  if (callee.type !== 'MemberExpression' || callee.computed || nameOf(callee.property) !== 'assign'
    || callee.object.type !== 'Identifier' || callee.object.name !== 'Object' || path.scope.getBinding('Object')
    || args.length !== 3) return
  const [target, defaults, overrides] = args
  if (target.type !== 'ObjectExpression' || target.properties.length || defaults.type !== 'Identifier') return
  // Only a fresh merge with a lexical props parameter and an optional empty fallback.
  const props = overrides.type === 'LogicalExpression' && (overrides.operator === '||' || overrides.operator === '??')
    && overrides.right.type === 'ObjectExpression' && !overrides.right.properties.length ? overrides.left : overrides
  if (props.type !== 'Identifier') return
  const parameter = path.scope.getBinding(props.name)
  if (parameter?.kind === 'param' && parameter.constant) return defaults
}

function conditionalDefaults(node: ConditionalExpression, path: NodePath) {
  const { test, consequent, alternate } = node
  // Recognize `props && props.field ? props : defaults` only for a lexical parameter.
  if (consequent.type !== 'Identifier' || test.type !== 'LogicalExpression' || test.operator !== '&&'
    || test.left.type !== 'Identifier' || test.left.name !== consequent.name
    || test.right.type !== 'MemberExpression' || memberName(test.right) == null
    || test.right.object.type !== 'Identifier' || test.right.object.name !== consequent.name) return
  const parameter = path.scope.getBinding(consequent.name)
  if (parameter?.kind === 'param' && parameter.constant && alternate.type === 'Identifier') return alternate
}

function defaultObjectMarker(node: MemberExpression, path: NodePath) {
  const key = memberName(node)
  if (!key) return
  const selected = constInitializer(node.object, path)
  if (!selected?.node) return
  const alternate = selected.node.type === 'ConditionalExpression' ? conditionalDefaults(selected.node, selected.path)
    : selected.node.type === 'CallExpression' ? mergedDefaults(selected.node, selected.path) : undefined
  if (!alternate) return
  const defaults = constInitializer(alternate, selected.path)
  if (defaults?.node?.type !== 'ObjectExpression'
    || !defaults.path.parentPath.parentPath?.isProgram()
    || path.scope.getBinding(alternate.name) !== defaults.binding) return
  // Allow only the recognized selection or merge and local reads of either object.
  if (!defaults.binding.referencePaths.every(ref => ref.node === alternate || isLocalObjectRead(ref))
    || !selected.binding.referencePaths.every(isLocalObjectRead)) return

  let marker: string | undefined
  for (const prop of defaults.node.properties) {
    if (prop.type !== 'ObjectProperty' || prop.computed) return
    const name = nameOf(prop.key)
    if (name == null || name === '__proto__') return
    if (name !== key) continue
    if (marker !== undefined) return
    marker = staticString(prop.value, defaults.path)
    if (!marker || !compositionAudioMarkerPattern.test(marker)) return
  }
  if (!marker) return
  const identity = selected.node.type === 'ConditionalExpression'
    ? { defaultsName: alternate.name, selectedName: selected.binding.identifier.name } : undefined
  return { defaultMarker: marker, identity }
}

function sectionMapRows(binding: Binding): Binding[] | undefined {
  const rows: Binding[] = []
  for (const reference of binding.referencePaths) {
    const member = reference.parentPath
    if (!member?.isMemberExpression() || reference.key !== 'object') return
    const name = memberName(member.node)
    if (name === 'length' && isPropertyRead(member)) continue
    const call = member.parentPath
    if (name !== 'map' || member.key !== 'callee' || !call.isCallExpression() || call.node.arguments.length !== 1) return
    const callback = call.get('arguments')[0]
    if (!callback.isArrowFunctionExpression()) return
    const [first, ...rest] = callback.node.params
    if (first?.type !== 'Identifier' || rest.length > 1 || rest.some(param => param.type !== 'Identifier')) return
    const row = callback.scope.getOwnBinding(first.name)
    if (!row?.constant || !row.referencePaths.every(staticPropertyRead)) return
    rows.push(row)
  }
  return rows
}

function staticSectionMarkers(binding: Binding): Set<string> | undefined {
  if (binding.kind !== 'const' || !binding.constant || !binding.path.isVariableDeclarator()
    || !binding.path.parentPath.parentPath?.isProgram()) return
  const { id, init } = binding.path.node
  if (id.type !== 'Identifier' || init?.type !== 'ArrayExpression') return
  const markers = new Set<string>()
  for (const item of init.elements) {
    if (item?.type !== 'ObjectExpression') return
    let hasAudio = false
    for (const prop of item.properties) {
      if (prop.type !== 'ObjectProperty' || prop.computed || nameOf(prop.key) === '__proto__') return
      if (nameOf(prop.key) !== 'audio') continue
      if (hasAudio) return
      hasAudio = true
      if (prop.value.type === 'NullLiteral' || prop.value.type === 'BooleanLiteral') continue
      const value = staticString(prop.value, binding.path)
      if (value === undefined) return
      if (compositionAudioMarkerPattern.test(value)) markers.add(value)
    }
  }
  return markers
}

type AudioDesign = {
  code: string
  props?: Record<string, unknown>
  animation?: { fps?: number; durationInSeconds?: number; durationInFrames?: number }
}

function rootComponent(program: NodePath<Program>, code: string) {
  // A module default wins over the named component in DynamicDesign.
  const exported = program.get('body').find(statement => statement.isExportDefaultDeclaration())
  if (exported?.isExportDefaultDeclaration()) return exported.get('declaration')
  const binding = program.scope.getBinding(pickRemotionComponentName(normalizeRemotionScopeDeclarations(code)))
  if (!binding?.constant) return
  return binding.path.isVariableDeclarator() ? binding.path.get('init') : binding.path
}

function sequenceIsVisible(open: JSXOpeningElement, frames: number) {
  let from = 0
  for (const attr of open.attributes) {
    if (attr.type === 'JSXSpreadAttribute') return false
    const name = nameOf(attr.name)
    if (name !== 'from' && name !== 'durationInFrames') return false
    if (attr.value?.type !== 'JSXExpressionContainer' || attr.value.expression.type !== 'NumericLiteral') return false
    const n = attr.value.expression.value
    if (name === 'from') from = n
    else if (n <= 0) return false
  }
  return from < frames
}

/** Only require direct root reads in unconditional JSX. No component execution,
 * fallback prediction, or attempts to infer a track from another revision. */
export function missingCompositionAudioProps({ code, props, animation }: AudioDesign): string[] {
  const frames = animation?.durationInFrames ?? Math.round((animation?.fps || 30) * (animation?.durationInSeconds || 0))
  if (!(frames > 1) || !/\b(?:Html5)?Audio\b/.test(code)) return []
  const missing = new Set<string>()
  try {
    const tree = parse(code, { sourceType: 'unambiguous', plugins: ['jsx', 'typescript'] })
    let ambiguous = false
    traverse(tree, {
      WithStatement() { ambiguous = true },
      ReferencedIdentifier(path) {
        if (['module', 'exports', 'arguments', 'eval'].includes(path.node.name)) ambiguous = true
      },
      MemberExpression(path) {
        if (memberName(path.node) === 'defaultProps') ambiguous = true
      },
      ExportSpecifier(path) {
        if (nameOf(path.node.exported) === 'default') ambiguous = true
      },
      Program(program) {
        const root = rootComponent(program, code)
        if (!root || (!root.isFunctionDeclaration() && !root.isArrowFunctionExpression() && !root.isFunctionExpression())) return
        const [param] = root.node.params
        if (param?.type !== 'Identifier' || root.node.params.length !== 1) return
        const binding = root.scope.getOwnBinding(param.name)
        // A constant binding can still be written through, aliased or passed to
        // a helper that supplies defaults. Direct JSX prop forwarding is inert.
        if (!binding?.constant || !binding.referencePaths.every(ref => staticPropertyRead(ref)
          || (ref.parentPath?.isJSXExpressionContainer() && ref.parentPath.parentPath.isJSXAttribute()))) return
        let output = root.get('body') as NodePath
        if (output.isBlockStatement()) {
          const statements = output.get('body')
          const last = statements.pop()
          if (!last?.isReturnStatement() || statements.some(s => !s.isVariableDeclaration()
            && !s.isExpressionStatement() && !s.isFunctionDeclaration() && !s.isEmptyStatement())) return
          const argument = last.get('argument')
          if (!argument.isExpression()) return
          output = argument
        }

        function visit(path: NodePath, inSequence = false) {
          if (path.isJSXFragment()) {
            for (const child of path.get('children')) visit(child, inSequence)
            return
          }
          if (!path.isJSXElement()) return
          const opening = path.get('openingElement')
          const { name, attributes } = opening.node
          if (hasShadowedJSXFactory(opening) || (name.type === 'JSXIdentifier' && /^[a-z]/.test(name.name))) return
          if (isAudio(name, opening)) {
            if (name.type === 'JSXMemberExpression' && opening.scope.getBinding(name.property.name)) return
            const src = attributes.findLast(a => a.type === 'JSXSpreadAttribute' || nameOf(a.name) === 'src')
            if (src?.type !== 'JSXAttribute' || src.value?.type !== 'JSXExpressionContainer') return
            const expr = src.value.expression
            if (expr.type !== 'MemberExpression' || expr.object.type !== 'Identifier'
              || opening.scope.getBinding(expr.object.name) !== binding) return
            const key = memberName(expr)
            if (key && /^[a-zA-Z_$][\w$]*$/.test(key) && !(key in Object.prototype) && props?.[key] == null) missing.add(key)
            return
          }
          if (name.type !== 'JSXIdentifier' || opening.scope.getBinding(name.name)) return
          if (name.name === 'Sequence') {
            if (inSequence || !sequenceIsVisible(opening.node, frames)) return
            inSequence = true
          } else if (name.name !== 'AbsoluteFill') return
          for (const child of path.get('children')) visit(child, inSequence)
        }
        visit(output)
      },
    })
    if (ambiguous) return []
  } catch {
    // Unsupported syntax is not evidence that a source is missing.
    return []
  }
  return [...missing]
}

export class MissingCompositionAudioPropsError extends Error {
  constructor(keys: string[]) {
    super(`Missing required Audio src in composition.props: ${keys.join(', ')}. Restore the complete props from this revision's original audio mapping, including when reusing code_path. Do not regenerate or substitute tracks.`)
  }
}

export function compositionAudioPropsError(design: AudioDesign) {
  const missing = missingCompositionAudioProps(design)
  if (missing.length) return new MissingCompositionAudioPropsError(missing)
}

type AudioMarkerSite = { start: number; end: number } & (
  { marker: string; jsxLiteral: boolean; projectOnly?: boolean } | { sectionMarkers: Set<string> } |
  { defaultMarker: string; identity?: { defaultsName: string; selectedName: string }; sourceName: string }
)

function audioMarkerSites(code: string) {
  const sites: AudioMarkerSite[] = []
  if (!/<<<audio_/i.test(code)) return sites
  let tree
  try {
    tree = parse(code, { sourceType: 'unambiguous', plugins: ['jsx', 'typescript'], allowReturnOutsideFunction: true })
  } catch {
    return sites
  }
  const sectionRows = new Map<Binding, Set<string>>()
  const logicalFallbacks = new Map<Binding, StringLiteral>()
  const audioSourceReads = new Set<Node>()
  const componentCalls = new Map<Binding, NodePath<JSXOpeningElement>[]>()
  const argumentsUsers = new Set<Node>()
  let hasDynamicScope = false
  let referencesEval = false
  function record(node: Node, path: NodePath, jsxLiteral = false) {
    if (node.start == null || node.end == null) return
    const { start, end } = node
    const marker = staticString(node, path)
    if (marker && compositionAudioMarkerPattern.test(marker)) {
      sites.push({ start, end, marker, jsxLiteral })
    } else if (node.type === 'Identifier') {
      if (hasShadowedJSXFactory(path)) return
      const init = constInitializer(node, path)
      const expression = init?.node
      if (!init || expression?.type !== 'LogicalExpression' || (expression.operator !== '||' && expression.operator !== '??')) return
      const fallback = expression.right
      if (fallback.type !== 'StringLiteral' || !compositionAudioMarkerPattern.test(fallback.value)) return
      logicalFallbacks.set(init.binding, fallback)
      audioSourceReads.add(node)
    } else if (node.type === 'MemberExpression' && node.object.type === 'Identifier') {
      const binding = path.scope.getBinding(node.object.name)
      const sectionMarkers = memberName(node) === 'audio' && binding && sectionRows.get(binding)
      if (sectionMarkers) {
        sites.push({ start, end, sectionMarkers })
      } else {
        if (hasShadowedJSXFactory(path)) return
        audioSourceReads.add(node)
        const fallback = defaultObjectMarker(node, path)
        if (fallback) sites.push({
          start, end, ...fallback,
          sourceName: path.scope.generateUidIdentifier('audioSource').name,
        })
      }
    }
  }
  traverse(tree, {
    Program(path) {
      // Follow lexical bindings only while the array and every row stay local
      // to ordinary map callbacks. A const alone does not prevent mutation.
      for (const binding of Object.values(path.scope.bindings)) {
        const markers = staticSectionMarkers(binding)
        if (!markers?.size) continue
        for (const row of sectionMapRows(binding) ?? []) sectionRows.set(row, markers)
      }
    },
    WithStatement() {
      hasDynamicScope = true
    },
    ReferencedIdentifier(path) {
      // TypeScript can wrap a direct eval call before emitting bare JavaScript.
      if (path.node.name === 'eval') referencesEval = true
      // A regular function can also read or mutate props via arguments[0].
      if (path.node.name === 'arguments') {
        const owner = path.findParent(p => p.isFunction() && !p.isArrowFunctionExpression())
        if (owner) argumentsUsers.add(owner.node)
      }
    },
    JSXOpeningElement(path) {
      // Lowercase JSX tags are intrinsic, even when an import shares their name.
      if (path.node.name.type === 'JSXIdentifier' && /^[a-z]/.test(path.node.name.name)) return
      if (!isAudio(path.node.name, path)) {
        const props = localComponentProps(path)
        if (props) {
          const calls = componentCalls.get(props) ?? []
          calls.push(path)
          componentCalls.set(props, calls)
        }
        return
      }
      // A later spread or src can overwrite the source.
      const src = path.node.attributes.findLast(attr => attr.type === 'JSXSpreadAttribute' || nameOf(attr.name) === 'src')
      if (src?.type !== 'JSXAttribute' || !src.value) return
      if (src.value.type === 'StringLiteral') record(src.value, path, true)
      if (src.value.type === 'JSXExpressionContainer') record(src.value.expression, path)
    },
    CallExpression(path) {
      if (path.node.callee.type === 'Identifier' && path.node.callee.name === 'eval') hasDynamicScope = true
      const [component, props] = path.node.arguments
      if (props?.type !== 'ObjectExpression' || !isCreateElement(path.node.callee, path) || !isAudio(component, path)) return
      const src = props.properties.findLast(prop => prop.type === 'SpreadElement'
        || (prop.computed && prop.key.type !== 'StringLiteral') || nameOf(prop.key) === 'src')
      if (src?.type === 'ObjectProperty' && (!src.computed || src.key.type === 'StringLiteral') && nameOf(src.key) === 'src') {
        record(src.value, path)
      }
    },
  })
  if (hasDynamicScope) return sites.filter(site => 'jsxLiteral' in site)
  if (referencesEval) return sites.filter(site => !('defaultMarker' in site))
  for (const [props, calls] of componentCalls) {
    if (argumentsUsers.has(props.scope.path.node)) continue
    const names = directAudioProps(props, audioSourceReads)
    if (!names?.size) continue
    for (const call of calls) {
      // Resolve only the final explicit value after any spread.
      const seen = new Set<string>()
      const attrs = call.node.attributes
      for (let i = attrs.length - 1; i >= 0; i--) {
        const attr = attrs[i]
        if (attr.type === 'JSXSpreadAttribute') break
        const name = nameOf(attr.name)
        if (!name || !names.has(name) || seen.has(name)) continue
        seen.add(name)
        const value = attr.value?.type === 'JSXExpressionContainer' ? attr.value.expression : attr.value
        if (value?.start == null || value.end == null) continue
        const marker = staticString(value, call)
        if (marker && compositionAudioMarkerPattern.test(marker)) {
          sites.push({ start: value.start, end: value.end, marker, jsxLiteral: attr.value === value, projectOnly: true })
        }
      }
    }
  }
  for (const [binding, fallback] of logicalFallbacks) {
    // Changing the initializer is safe only when every lexical read supplies
    // an effective audio source. The original short circuit stays in place.
    if (fallback.start == null || fallback.end == null || !binding.referencePaths.every(ref => audioSourceReads.has(ref.node))) continue
    sites.push({ start: fallback.start, end: fallback.end, marker: fallback.value, jsxLiteral: false, projectOnly: true })
  }
  return sites
}

/**
 * Keep non-audio uses of a marker intact. A patch may use a different Audio
 * Index, so leave labels already present in its base alone.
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
  function boundRef(marker: string, options?: { projectOnly?: boolean }): string | undefined {
    if (inherited?.includes(marker.toLowerCase())) return
    const ref = resolveCompositionAudioMarker(marker, attachments, options)
    if (ref !== marker) return JSON.stringify(ref)
  }
  for (const site of sites.sort((a, b) => b.start - a.start)) {
    const { start, end } = site
    let replacement: string
    if ('sectionMarkers' in site) {
      const cases: string[] = []
      for (const marker of site.sectionMarkers) {
        const ref = boundRef(marker)
        if (ref) cases.push(`case ${JSON.stringify(marker)}: return ${ref};`)
      }
      if (!cases.length) continue
      // Evaluate the original source once and leave all unmatched values alone.
      replacement = `((source) => { switch (source) { ${cases.join(' ')} default: return source; } })(${code.slice(start, end)})`
    } else if ('defaultMarker' in site) {
      const { defaultMarker, identity, sourceName } = site
      const ref = boundRef(defaultMarker, { projectOnly: true })
      if (!ref) continue
      if (identity) {
        const { defaultsName, selectedName } = identity
        // The props branch can run before a hoisted composition's defaults are
        // initialized. In that case the identity check must preserve the source.
        replacement = `((${sourceName}) => { if (${sourceName} === ${JSON.stringify(defaultMarker)}) { try { if (${selectedName} === ${defaultsName}) return ${ref}; } catch {} } return ${sourceName}; })(${code.slice(start, end)})`
      } else {
        // Object.assign creates a fresh object. Read the merged source once and
        // preserve every override that differs from the exact default marker.
        replacement = `((${sourceName}) => ${sourceName} === ${JSON.stringify(defaultMarker)} ? ${ref} : ${sourceName})(${code.slice(start, end)})`
      }
    } else {
      const ref = boundRef(site.marker, { projectOnly: site.projectOnly })
      if (!ref) continue
      replacement = site.jsxLiteral ? `{${ref}}` : ref
    }
    code = code.slice(0, start) + replacement + code.slice(end)
  }
  return code
}
