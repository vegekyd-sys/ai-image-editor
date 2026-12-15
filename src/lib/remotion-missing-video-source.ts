import { parse } from '@babel/parser'
import traverse, { type Binding, type NodePath } from '@babel/traverse'
import * as t from '@babel/types'
import type { DesignPayload } from '@/types'
import { resolveEditableId } from './editor/editable-react-runtime'

const videoTags = new Set(['Video', 'OffthreadVideo', 'Html5Video'])
const transparentTags = new Set(['AbsoluteFill', 'div', 'main', 'section', 'article', 'span'])
const math = { round: Math.round, floor: Math.floor, ceil: Math.ceil }
const unknown = Symbol('unknown')

type Missing = { dictionary?: string; key: string; line: number; row?: string }
type Fields = Map<string, Value>
type Value = typeof unknown | string | number | boolean | null | Missing | Fields
type Fn = t.FunctionDeclaration | t.FunctionExpression | t.ArrowFunctionExpression
type Scope = Map<t.Identifier, Value>
type Window = { offset: number; start: number; end: number }

export class MissingRemotionVideoSourceError extends Error {
  readonly code = 'missing_video_source'

  constructor(sources: string[]) {
    super(`Composition has missing Remotion video sources: ${sources.join('; ')}. Bind each listed field to its intended video source (Media Index or a readable video URL), then save and export again. If a video is optional, render it only when its source is available.`)
  }
}

function keyOf(node: t.Node, computed: boolean): string | undefined {
  if (!computed && t.isIdentifier(node)) return node.name
  if (t.isStringLiteral(node)) return node.value
}

function isMissing(value: Value): value is Missing {
  return typeof value === 'object' && value !== null && !(value instanceof Map)
}

function isScalar(value: Value): value is string | number | boolean | null {
  return value === null || ['string', 'number', 'boolean'].includes(typeof value)
}

function asFunction(path: NodePath<t.Node | null | undefined> | undefined): NodePath<Fn> | undefined {
  if (path?.isVariableDeclarator()) path = path.get('init')
  if (path?.isFunctionDeclaration() || path?.isFunctionExpression() || path?.isArrowFunctionExpression()) {
    if (!path.node.async && !path.node.generator) return path
  }
}

function returnedValue(node: t.Node | null | undefined) {
  if (t.isBlockStatement(node) && node.body.length === 1) node = node.body[0]
  return t.isReturnStatement(node) ? node.argument : undefined
}

// Admit only a helper's explicit non-string return. Its string transform is
// irrelevant to this proof, and never evaluated by the submission service.
function nonStringProjection(fn: Fn) {
  if (!t.isIdentifier(fn.params[0]) || fn.params.length !== 1 || !t.isBlockStatement(fn.body)) return
  const param = fn.params[0]
  const [guard] = fn.body.body
  if (!t.isIfStatement(guard) || guard.alternate) return
  // The right test is short-circuited for undefined, including indexed reads.
  const test = t.isLogicalExpression(guard.test, { operator: '||' }) ? guard.test.left : guard.test
  if (!t.isBinaryExpression(test, { operator: '!==' })) return
  const { left, right } = test
  if (!t.isUnaryExpression(left, { operator: 'typeof' }) || !t.isIdentifier(left.argument, { name: param.name })
    || !t.isStringLiteral(right, { value: 'string' })) return
  const result = returnedValue(guard.consequent)
  if (t.isObjectExpression(result) && result.properties.every(field => t.isObjectProperty(field)
    && keyOf(field.key, field.computed) !== undefined && keyOf(field.key, field.computed) !== '__proto__'
    && (t.isIdentifier(field.value, { name: param.name }) || t.isStringLiteral(field.value)
      || t.isNumericLiteral(field.value) || t.isBooleanLiteral(field.value) || t.isNullLiteral(field.value)))) {
    return { param, result }
  }
}

function constInitializer(path: NodePath, name: string) {
  const binding = path.scope.getBinding(name)
  if (binding?.kind === 'const' && binding.constant && binding.path.isVariableDeclarator()) {
    return binding.path.get('init')
  }
}

function literalMap(path: NodePath<t.CallExpression>) {
  const callee = path.get('callee')
  if (!callee.isMemberExpression() || keyOf(callee.node.property, callee.node.computed) !== 'map') return
  const receiver = callee.get('object')
  if (!receiver.isIdentifier()) return
  const binding = receiver.scope.getBinding(receiver.node.name)
  const list = constInitializer(receiver, receiver.node.name)
  if (!list?.isArrayExpression() || !list.get('elements').every(item => item.isObjectExpression())) return
  // Another use could mutate the array or give its rows to a second callback.
  if (binding?.referencePaths.length !== 1 || binding.referencePaths[0].node !== receiver.node) return
  return { list, name: receiver.node.name }
}

/**
 * Trace root props and literal shot tables feeding JSX video sources. Unsupported syntax
 * means no diagnosis. This pass does not run composition code or read media.
 */
export function findMissingRemotionVideoSources(
  code: string,
  entryName: string,
  animation: DesignPayload['animation'],
  designProps?: DesignPayload['props'],
): string[] {
  if (typeof code !== 'string' || code.length > 300_000
    || !/\b(?:OffthreadVideo|Html5Video|Video)\b/.test(code)) return []

  const fps = animation?.fps || 30
  const frames = Math.max(1, Math.round(fps * (animation?.durationInSeconds || 1 / fps)))
  const findings = new Set<string>()
  const active = new Set<Fn>()
  const activeTiming = new Set<Fn>()
  const paths = new Map<t.Node, NodePath>()
  let program: NodePath<t.Program> | undefined
  const jsonProps = designProps && Object.getPrototypeOf(designProps) === Object.prototype ? designProps : undefined
  let rootPropsBinding: Binding | undefined
  let budget = 20_000
  let opaqueScope = false
  const objectSafety = new Map<Binding, boolean>()

  try {
    traverse(parse(code, { sourceType: 'unambiguous', plugins: ['jsx', 'typescript'] }), {
      enter(path) {
        paths.set(path.node, path)
        if (path.isProgram()) program = path
        // These can change lexical resolution, the runtime entry, or the
        // prototype that a supposedly missing object key would fall back to.
        if (path.isWithStatement() || (path.isReferencedIdentifier()
          && ['arguments', 'eval', 'Function', 'require', 'module', 'exports'].includes(path.node.name))) opaqueScope = true
        if (path.isReferencedIdentifier({ name: 'Math' }) && !path.scope.getBinding('Math')) {
          const member = path.parentPath
          if (!member?.isMemberExpression() || member.node.object !== path.node || !isRead(member, true)) opaqueScope = true
        }
        if (path.isMemberExpression() || path.isOptionalMemberExpression()) {
          const key = keyOf(path.node.property, path.node.computed)
          if (key && ['__proto__', 'prototype', 'getPrototypeOf', 'setPrototypeOf'].includes(key)) opaqueScope = true
        }
      },
    })
    if (!program || opaqueScope || !Number.isFinite(frames)) return []
    const body = program.get('body')
    if (body.some(path => path.isExportNamedDeclaration() && path.node.specifiers.some(specifier =>
      'exported' in specifier && keyOf(specifier.exported, false) === 'default'
    ))) return []
    const exported = body.filter(path => path.isExportDefaultDeclaration())
    const declaration = exported[0]?.get('declaration')
    if (!declaration && entryName !== 'Design' && program.scope.getBinding('Design')) return []
    const entryId = declaration?.isIdentifier() ? declaration.node
      : declaration?.isFunctionDeclaration() ? declaration.node.id : undefined
    const root = program.scope.getBinding(entryId?.name ?? entryName)
    const entry = declaration && !declaration.isIdentifier()
      ? asFunction(declaration) : root?.constant ? asFunction(root.path) : undefined
    if (!entry) return []

    const param = entry.node.params[0]
    // Only the renderer's actual entry receives the explicit design JSON.
    // A component reference that can install defaultProps or escape leaves
    // field presence unknown, as does a root props object that can be mutated.
    if (jsonProps && root?.constant && asFunction(root.path)?.node === entry.node && t.isIdentifier(param)
      && root.referencePaths.every(ref => ref.isExportDefaultDeclaration() || ref.parentPath?.isExportDefaultDeclaration()
        || ref.parentPath?.isJSXOpeningElement() || ref.parentPath?.isJSXClosingElement())) {
      const binding = entry.scope.getBinding(param.name)
      if (binding?.constant && binding.referencePaths.every(ref => {
        const member = ref.parentPath
        if (!member?.isMemberExpression() || member.node.object !== ref.node) return false
        // A nested JSON array's map cannot receive the root props as its
        // receiver. A missing array cannot invoke map at all. In both cases
        // still check every callback reference for writes or escapes.
        const key = keyOf(member.node.property, member.node.computed)
        const method = member.parentPath
        const arrayMap = key !== undefined && (Array.isArray(jsonProps[key])
          || (!(key in Object.prototype) && !Object.hasOwn(jsonProps, key)))
          && method?.isMemberExpression() && method.node.object === member.node
          && keyOf(method.node.property, method.node.computed) === 'map'
          && method.parentPath?.isCallExpression() && method.parentPath.node.callee === method.node
        return isRead(member, arrayMap)
      })) {
        rootPropsBinding = binding
        objectSafety.set(binding, true)
      }
    }
    renderFunction(entry.node, new Map(), new Map(), { offset: 0, start: 0, end: frames })
    return budget >= 0 ? [...findings] : []
  } catch {
    // Syntax/compile failures and constructs outside the proof belong to the renderer.
    return []
  }

  // A mutable value is usable only while every lexical reference is a read
  // or a directly forwarded JSX prop whose receiving binding is also read-only.
  function readOnlyObject(binding: Binding | undefined): boolean {
    if (!binding?.constant || --budget < 0) return false
    if (objectSafety.has(binding)) return objectSafety.get(binding)!
    objectSafety.set(binding, false) // Recursive forwarding stays opaque.
    const safe = binding.referencePaths.every(readOnlyUse)
    objectSafety.set(binding, safe)
    return safe
  }

  function readOnlyUse(ref: NodePath): boolean {
    const parent = ref.parentPath
    if (parent?.isMemberExpression() && parent.node.object === ref.node) return isRead(parent)
    if (!parent?.isJSXExpressionContainer() || !parent.parentPath?.isJSXAttribute()) return false
    const attr = parent.parentPath
    if (!t.isJSXIdentifier(attr.node.name) || ['children', 'key', 'ref'].includes(attr.node.name.name)) return false
    const opening = attr.parentPath
    if (!opening?.isJSXOpeningElement() || !t.isJSXIdentifier(opening.node.name)
      || !/^[A-Z]/.test(opening.node.name.name)) return false
    const fn = localComponent(opening, opening.node.name.name)
    const param = fn?.node.params[0]
    // A component with no props cannot get the forwarded object.
    if (!param) return !!fn
    if (!t.isObjectPattern(param)) return false
    for (const field of param.properties) {
      if (!t.isObjectProperty(field) || field.computed) return false
      if (keyOf(field.key, false) !== attr.node.name.name) continue
      if (!t.isIdentifier(field.value)) return false
      const receiving = fn?.scope.getBinding(field.value.name)
      if (!readOnlyObject(receiving)) return false
    }
    return true
  }

  // Only a direct comparison between this row's field and a scalar literal
  // can exclude an effect. Unknown conditions leave both branches reachable.
  function rowGuard(node: t.Node, row: Binding, fields: Fields): boolean | undefined {
    if (--budget < 0) return
    if (t.isLogicalExpression(node) && (node.operator === '&&' || node.operator === '||')) {
      const left = rowGuard(node.left, row, fields)
      if (left === undefined || left === (node.operator === '||')) return left
      return rowGuard(node.right, row, fields)
    }
    if (!t.isBinaryExpression(node) || (node.operator !== '===' && node.operator !== '!==')) return
    const field = t.isMemberExpression(node.left) ? node.left : node.right
    const literal = field === node.left ? node.right : node.left
    if (!t.isMemberExpression(field) || !t.isIdentifier(field.object)
      || paths.get(field)?.scope.getBinding(field.object.name) !== row) return
    const key = keyOf(field.property, field.computed)
    const value = key === undefined ? undefined : fields.get(key)
    if (value === undefined || !isScalar(value)) return
    const expected = t.isStringLiteral(literal) || t.isNumericLiteral(literal) || t.isBooleanLiteral(literal)
      ? literal.value : t.isNullLiteral(literal) ? null : unknown
    if (expected === unknown) return
    return node.operator === '===' ? value === expected : value !== expected
  }

  function inactiveRowUse(ref: NodePath, row: Binding, fields: Fields): boolean {
    for (let child = ref; child.parentPath && child !== row.scope.path; child = child.parentPath) {
      const parent = child.parentPath
      if (parent.isConditionalExpression() && child.node !== parent.node.test) {
        const test = rowGuard(parent.node.test, row, fields)
        if (test !== undefined && child.node !== (test ? parent.node.consequent : parent.node.alternate)) return true
      }
      if (parent.isLogicalExpression() && child.node === parent.node.right) {
        const left = rowGuard(parent.node.left, row, fields)
        if ((parent.node.operator === '&&' && left === false) || (parent.node.operator === '||' && left === true)) return true
      }
    }
    return false
  }

  function localComponent(path: NodePath, name: string) {
    const binding = path.scope.getBinding(name)
    if (!binding?.constant || !binding.referencePaths.every(ref =>
      ref.parentPath?.isJSXOpeningElement() || ref.parentPath?.isJSXClosingElement()
    )) return
    return asFunction(binding.path)
  }

  function projectionAt(path: NodePath, name: string) {
    const binding = path.scope.getBinding(name)
    const fn = binding?.constant ? asFunction(binding.path) : undefined
    return fn && nonStringProjection(fn.node)
  }

  function read(node: t.Node | null | undefined, scope: Scope): Value {
    if (!node || --budget < 0) return unknown
    if (t.isStringLiteral(node) || t.isNumericLiteral(node) || t.isBooleanLiteral(node)) return node.value
    if (t.isNullLiteral(node)) return null
    if (t.isIdentifier(node)) {
      const path = paths.get(node)
      const binding = path?.scope.getBinding(node.name)
      if (binding && scope.has(binding.identifier)) return scope.get(binding.identifier)!
      if (path) {
        const init = constInitializer(path, node.name)
        if (init?.node && (init.node.end! <= node.start! || (init.scope.path.isProgram() && path.getFunctionParent()))) {
          const value = read(init.node, scope)
          return !(value instanceof Map) || readOnlyObject(binding) ? value : unknown
        }
      }
    }
    if (t.isCallExpression(node) && t.isIdentifier(node.callee) && node.arguments.length === 1) {
      const arg = read(node.arguments[0], scope)
      const path = paths.get(node)
      const projection = path && projectionAt(path, node.callee.name)
      if (projection && isMissing(arg)) return read(projection.result, new Map(scope).set(projection.param, arg))
      const binding = path?.scope.getBinding(node.callee.name)
      const fn = binding?.constant ? asFunction(binding.path)?.node : undefined
      if (typeof arg === 'number' && fn && fn.params.length === 1 && t.isIdentifier(fn.params[0])
        && !activeTiming.has(fn)) {
        const value = t.isBlockStatement(fn.body) ? returnedValue(fn.body) : fn.body
        if (!isTimingFormula(value)) return unknown
        activeTiming.add(fn)
        const result = read(value, new Map(scope).set(fn.params[0], arg))
        activeTiming.delete(fn)
        return typeof result === 'number' ? result : unknown
      }
    }
    if (t.isCallExpression(node) && t.isIdentifier(node.callee, { name: 'useVideoConfig' }) && !node.arguments.length) {
      const binding = paths.get(node)?.scope.getBinding(node.callee.name)
      if (!binding || (isRemotionImport(binding.path) && binding.path.isImportSpecifier()
        && keyOf(binding.path.node.imported, false) === node.callee.name)) return new Map([['fps', fps]])
    }
    if (t.isObjectExpression(node)) {
      const fields: Fields = new Map()
      for (const prop of node.properties) {
        const key = t.isObjectProperty(prop) ? keyOf(prop.key, prop.computed) : undefined
        if (key === undefined || key === '__proto__' || !t.isObjectProperty(prop)) return unknown
        fields.set(key, read(prop.value, scope))
      }
      return fields
    }
    if (t.isMemberExpression(node)) {
      const key = keyOf(node.property, node.computed)
      if (key === undefined || key in Object.prototype) return unknown
      const fields = read(node.object, scope)
      if (fields instanceof Map && fields.has(key)) return fields.get(key)!
      if (!t.isIdentifier(node.object)) return unknown
      const path = paths.get(node)
      const init = path && constInitializer(path, node.object.name)
      const binding = path?.scope.getBinding(node.object.name)
      if (fields instanceof Map && jsonProps && binding && binding === rootPropsBinding
        && !Object.hasOwn(jsonProps, key)) return { key, line: node.loc?.start.line ?? 0 }
      // Only a closed const dictionary of literal keys can prove absence.
      if (init?.isObjectExpression() && fields instanceof Map && binding?.referencePaths.every(ref =>
        ref.parentPath?.isMemberExpression() && ref.parentPath.node.object === ref.node
        && keyOf(ref.parentPath.node.property, ref.parentPath.node.computed) !== undefined && isRead(ref.parentPath)
      )) return { dictionary: node.object.name, key, line: node.loc?.start.line ?? 0 }
      return unknown
    }
    if (t.isBinaryExpression(node)) {
      const left = read(node.left, scope)
      const right = read(node.right, scope)
      if (left === unknown || right === unknown) return unknown
      if (node.operator === '===' || node.operator === '!==') {
        if (!(isMissing(left) || isScalar(left)) || !(isMissing(right) || isScalar(right))) return unknown
        const equal = (isMissing(left) ? undefined : left) === (isMissing(right) ? undefined : right)
        return node.operator === '===' ? equal : !equal
      }
      if (node.operator === '*' && typeof left === 'number' && typeof right === 'number') return left * right
    }
    if (t.isCallExpression(node) && t.isMemberExpression(node.callee) && t.isIdentifier(node.callee.object, { name: 'Math' })
      && !paths.get(node)?.scope.getBinding('Math') && node.arguments.length === 1) {
      const method = keyOf(node.callee.property, node.callee.computed)
      const value = read(node.arguments[0], scope)
      if (method && Object.hasOwn(math, method) && typeof value === 'number') return math[method as keyof typeof math](value)
    }
    return unknown
  }

  function bind(pattern: t.Node | undefined, value: Value, scope: Scope) {
    if (t.isIdentifier(pattern)) {
      const binding = paths.get(pattern)?.scope.getBinding(pattern.name)
      if (binding?.constant) scope.set(pattern, value instanceof Map && !readOnlyObject(binding) ? unknown : value)
    }
    else if (t.isObjectPattern(pattern) && value instanceof Map) {
      for (const prop of pattern.properties) {
        if (!t.isObjectProperty(prop)) continue
        const key = keyOf(prop.key, prop.computed)
        if (key !== undefined) bind(prop.value, value.has(key) ? value.get(key)! : unknown, scope)
      }
    }
  }

  function renderFunction(fn: Fn, props: Value, outer: Scope, window: Window, literalRow = false) {
    if (active.has(fn) || --budget < 0) return
    const scope = new Map(outer)
    const param = fn.params[0]
    if (literalRow && t.isIdentifier(param) && props instanceof Map) {
      const binding = paths.get(param)?.scope.getBinding(param.name)
      // Check all reachable uses before trusting any field, including the
      // timing and discriminator used by the render walk.
      if (!binding?.constant || !binding.referencePaths.every(ref =>
        inactiveRowUse(ref, binding, props) || readOnlyUse(ref)
      )) return
      scope.set(binding.identifier, props)
    } else {
      bind(param, props, scope)
    }
    // Straight-line declarations and one definite return. Early returns or
    // control-flow statements leave the whole component for Remotion.
    const body = fn.body
    if (t.isBlockStatement(body) && !body.body.slice(0, -1).every(statement =>
      t.isVariableDeclaration(statement, { kind: 'const' })
    )) return
    if (t.isBlockStatement(body)) {
      for (const statement of body.body.slice(0, -1)) {
        if (t.isVariableDeclaration(statement)) {
          for (const { id, init } of statement.declarations) bind(id, read(init, scope), scope)
        }
      }
    }
    active.add(fn)
    walk(t.isBlockStatement(body) ? returnedValue(body.body.at(-1)) : body, scope, window)
    active.delete(fn)
  }

  function walk(node: t.Node | null | undefined, scope: Scope, window: Window) {
    if (!node || --budget < 0) return
    if (t.isJSXExpressionContainer(node)) return walk(node.expression, scope, window)
    if (t.isConditionalExpression(node) || t.isLogicalExpression(node, { operator: '&&' })) {
      const value = read(t.isConditionalExpression(node) ? node.test : node.left, scope)
      if (value === unknown || value instanceof Map) return
      const truthy = !isMissing(value) && Boolean(value)
      if (t.isConditionalExpression(node)) walk(truthy ? node.consequent : node.alternate, scope, window)
      else if (truthy) walk(node.right, scope, window)
      return
    }
    if (t.isCallExpression(node)) {
      const path = paths.get(node)
      const mapped = path?.isCallExpression() && literalMap(path)
      const callback = node.arguments[0]
      if (!mapped || node.arguments.length !== 1
        || !(t.isArrowFunctionExpression(callback) || t.isFunctionExpression(callback))
        || callback.params.length > 2 || callback.params.some(param => t.isRestElement(param))
        || callback.async || callback.generator) return
      for (const [index, item] of mapped.list.node.elements.entries()) {
        if (budget < 0) break
        const row = read(item, scope)
        if (!(row instanceof Map)) continue
        for (const [field, value] of row) {
          if (isMissing(value)) row.set(field, { ...value, row: `${mapped.name}[${index}].${field}` })
        }
        renderFunction(callback, row, scope, window, true)
      }
      return
    }
    if (t.isJSXFragment(node)) {
      const react = paths.get(node)?.scope.getBinding('React')
      if (react && !isReactImport(react.path)) return
      for (const child of node.children) walk(child, scope, window)
      return
    }
    if (!t.isJSXElement(node) || !t.isJSXIdentifier(node.openingElement.name)) return
    const tag = node.openingElement.name.name
    const path = paths.get(node)
    const react = path?.scope.getBinding('React')
    if (!path || (react && !isReactImport(react.path))) return
    const binding = path.scope.getBinding(tag)
    const props: Fields = new Map()
    let editableExpression: t.Expression | undefined
    for (const attr of node.openingElement.attributes) {
      if (!t.isJSXAttribute(attr) || !t.isJSXIdentifier(attr.name)) return
      if (attr.name.name !== 'key') {
        props.set(attr.name.name, attr.value === null ? true
          : t.isJSXExpressionContainer(attr.value) ? read(attr.value.expression, scope) : read(attr.value, scope))
      }
      if (attr.name.name === 'data-editable') {
        editableExpression = t.isJSXExpressionContainer(attr.value) && t.isExpression(attr.value.expression)
          ? attr.value.expression : undefined
      }
    }
    if (props.has('data-editable') && editableMayChange(props, editableExpression, scope)) return
    if (binding && !isRemotionImport(binding.path)) {
      const fn = localComponent(path, tag)
      if (fn && !props.has('children')) renderFunction(fn.node, props, scope, window)
      return
    }

    const name = binding?.path.isImportSpecifier() ? keyOf(binding.path.node.imported, false) ?? tag : tag
    if ((videoTags.has(name) || name === 'Sequence') && props.has('hidden') && props.get('hidden') !== false) return
    if (videoTags.has(name)) {
      const src = props.get('src')
      if (src && isMissing(src) && (src.row || !src.dictionary)) {
        const source = src.dictionary
          ? `absent key ${src.dictionary}[${JSON.stringify(src.key)}]`
          : `missing prop props[${JSON.stringify(src.key)}]`
        findings.add(`${src.row ?? `${name}.src`} reads ${source} (line ${src.line})`)
      }
      return
    }
    if (name === 'Sequence') {
      if (['trimBefore', 'freeze', 'children', 'duration'].some(key => props.has(key))) return
      const from = props.has('from') ? props.get('from') : 0
      const duration = props.has('durationInFrames') ? props.get('durationInFrames') : Infinity
      if (typeof from !== 'number' || !Number.isSafeInteger(from) || from < 0
        || typeof duration !== 'number' || !(duration > 0) || (duration !== Infinity && !Number.isSafeInteger(duration))) return
      const offset = window.offset + from
      window = { offset, start: Math.max(offset, window.start), end: Math.min(offset + duration, window.end) }
      if (window.end <= window.start) return
    } else if (!transparentTags.has(name) || props.has('children')) return
    for (const child of node.children) walk(child, scope, window)
  }

  function editableMayChange(props: Fields, expression: t.Expression | undefined, scope: Scope) {
    let id = props.get('data-editable')
    if (id === unknown && jsonProps && t.isCallExpression(expression)
      && t.isMemberExpression(expression.callee) && t.isIdentifier(expression.callee.object, { name: 'React' })
      && keyOf(expression.callee.property, expression.callee.computed) === '__makaronEditableId'
      && expression.arguments.length === 2) {
      const [value, list] = expression.arguments
      const candidates = literalEditableCandidates(list)
      if (candidates && isMissing(read(value, scope))) {
        // Undefined can resolve to an ID via a single candidate or an exact
        // path match. Use the runtime resolver before ruling out an override.
        id = resolveEditableId(undefined, candidates, jsonProps)
        if (id === undefined) return false
      }
    }
    const layerState = designProps?._layerState as { deleted?: unknown } | undefined
    if (Array.isArray(layerState?.deleted) && (typeof id === 'string'
      ? layerState.deleted.includes(id) : layerState.deleted.length > 0)) return true
    // Like createEditableReactRuntime, an unproven marker can only own
    // a matching src. A string override cannot match an absent source.
    if (!props.has('data-editable-provenance') && isMissing(props.get('src') ?? unknown)) return false
    return props.has('src') && (typeof id === 'string'
      ? typeof designProps?.[id] === 'string' : Object.values(designProps ?? {}).some(value => typeof value === 'string'))
  }
}

function literalEditableCandidates(node: t.Node) {
  if (!t.isArrayExpression(node)) return
  const candidates: Array<string | { id: string; paths: string[] }> = []
  for (const item of node.elements) {
    if (t.isStringLiteral(item)) {
      candidates.push(item.value)
      continue
    }
    if (!t.isObjectExpression(item) || item.properties.length !== 2) return
    const [id, paths] = item.properties
    if (!t.isObjectProperty(id) || !t.isObjectProperty(paths)
      || keyOf(id.key, id.computed) !== 'id' || !t.isStringLiteral(id.value)
      || keyOf(paths.key, paths.computed) !== 'paths' || !t.isArrayExpression(paths.value)) return
    const sourcePaths: string[] = []
    for (const path of paths.value.elements) {
      if (!t.isStringLiteral(path)) return
      sourcePaths.push(path.value)
    }
    candidates.push({ id: id.value.value, paths: sourcePaths })
  }
  return candidates
}

// Numeric timing aliases commonly lift Math.round(seconds * fps) into a
// single-argument helper. Restrict the body to that arithmetic shape.
function isTimingFormula(node: t.Node | null | undefined): boolean {
  if (t.isIdentifier(node) || t.isNumericLiteral(node)) return true
  if (t.isBinaryExpression(node, { operator: '*' })) return isTimingFormula(node.left) && isTimingFormula(node.right)
  return t.isCallExpression(node) && t.isMemberExpression(node.callee)
    && t.isIdentifier(node.callee.object, { name: 'Math' }) && !node.callee.computed
    && t.isIdentifier(node.callee.property) && Object.hasOwn(math, node.callee.property.name)
    && node.arguments.length === 1 && isTimingFormula(node.arguments[0])
}

function isRead(path: NodePath, allowCall = false): boolean {
  // A nested member or destructuring pattern can still make this access the
  // target of a write. A method call would hand the object to unknown code.
  let target = path
  for (let parent = target.parentPath; parent; parent = target.parentPath) {
    if ((parent.isMemberExpression() || parent.isOptionalMemberExpression()) && parent.node.object === target.node
      || parent.isArrayPattern() || parent.isObjectPattern() || parent.isRestElement()
      || parent.isObjectProperty() && parent.parentPath?.isObjectPattern()
      || parent.isAssignmentPattern() && parent.node.left === target.node
      || parent.isTSNonNullExpression() || parent.isTSAsExpression() || parent.isTSTypeAssertion()) {
      target = parent
      continue
    }
    if (parent.isAssignmentExpression() || parent.isForInStatement() || parent.isForOfStatement()) {
      return parent.node.left !== target.node
    }
    if (parent.isCallExpression() || parent.isOptionalCallExpression()) return allowCall || parent.node.callee !== target.node
    return !parent.isUpdateExpression() && !parent.isUnaryExpression({ operator: 'delete' })
      && !parent.isTaggedTemplateExpression()
  }
  return true
}

function isRemotionImport(path: NodePath) {
  return path.isImportSpecifier() && path.node.importKind !== 'type' && path.parentPath?.isImportDeclaration()
    && path.parentPath.node.importKind !== 'type' && ['remotion', '@remotion/media'].includes(path.parentPath.node.source.value)
}

function isReactImport(path: NodePath) {
  return (path.isImportDefaultSpecifier() || path.isImportNamespaceSpecifier())
    && path.parentPath?.isImportDeclaration()
    && path.parentPath.node.importKind !== 'type' && path.parentPath.node.source.value === 'react'
}
