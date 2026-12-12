import { parse } from '@babel/parser'
import traverse from '@babel/traverse'
import type * as t from '@babel/types'
import { transform } from 'sucrase'
import type { DesignPayload } from '@/types'
import { normalizeRemotionScopeDeclarations } from './remotion-code-normalization'

type Component = t.FunctionDeclaration | t.FunctionExpression | t.ArrowFunctionExpression
type Source = { value: unknown; label?: string }
type Bindings = Map<string, Source | undefined>
type Frames = { start: number; end: number }

const readOnlyArray: Source = { value: undefined }
const callbackData: Source = { value: undefined }

function property(source: Source | undefined, key: string): Source | undefined {
  const value = source?.value
  if (value instanceof Map) return value.get(key)
  if (value && typeof value === 'object' && Object.hasOwn(value, key)) {
    return { value: (value as Record<string, unknown>)[key], label: source?.label && `${source.label}.${key}` }
  }
}

function keyName(key: t.Node, computed: boolean) {
  if (!computed && key.type === 'Identifier') return key.name
  if (key.type === 'StringLiteral' || key.type === 'NumericLiteral') return String(key.value)
}

function isDataKey(key: string | undefined): key is string {
  return key !== undefined && key !== '__proto__' && key !== 'constructor' && key !== 'prototype'
}

// Follow only static values. In particular never execute user code to discover a URL.
function read(node: t.Node | null | undefined, env: Bindings): Source | undefined {
  if (!node) return
  switch (node.type) {
    case 'Identifier': {
      const source = env.get(node.name)
      return source === readOnlyArray ? undefined : source
    }
    case 'StringLiteral':
    case 'BooleanLiteral':
    case 'NumericLiteral': return { value: node.value }
    case 'TemplateLiteral':
      if (!node.expressions.length) return { value: node.quasis[0].value.cooked }
      break
    case 'MemberExpression': {
      const key = keyName(node.property, node.computed)
      if (key !== undefined) return property(read(node.object, env), key)
      break
    }
    case 'ObjectExpression': {
      const fields: Bindings = new Map()
      for (const field of node.properties) {
        // A spread can supply both a replacement source and playback controls.
        if (field.type !== 'ObjectProperty') return
        const key = keyName(field.key, field.computed)
        if (key === undefined) return
        fields.set(key, read(field.value, env))
      }
      return { value: fields }
    }
  }
}

function bind(pattern: t.Node, source: Source | undefined, env: Bindings): boolean {
  if (pattern.type === 'Identifier') {
    env.set(pattern.name, source)
    return true
  }
  if (pattern.type !== 'ObjectPattern') return false
  return pattern.properties.every(field => {
    if (field.type !== 'ObjectProperty') return false
    const key = keyName(field.key, field.computed)
    return key !== undefined && bind(field.value, property(source, key), env)
  })
}

function isFactory(node: t.Node, env: Bindings) {
  return node.type === 'MemberExpression' && !node.computed && node.object.type === 'Identifier'
    && node.object.name === 'React' && !env.has('React')
    && node.property.type === 'Identifier' && node.property.name === 'createElement'
}

function isReactFragment(node: t.Node, env: Bindings) {
  return node.type === 'MemberExpression' && !node.computed
    && node.object.type === 'Identifier' && node.object.name === 'React' && !env.has('React')
    && node.property.type === 'Identifier' && node.property.name === 'Fragment'
}

const factory = Symbol('React.createElement')
const pureHelpers = new Set(['useCurrentFrame', 'useVideoConfig', 'interpolate', 'spring', 'random', 'staticFile'])
const mathHelpers = new Set(['abs', 'ceil', 'floor', 'max', 'min', 'round', 'trunc'])

function isFactoryCall(node: t.Node, env: Bindings) {
  return isFactory(node, env) || (node.type === 'Identifier' && env.get(node.name)?.value === factory)
}

// A const initializer may still mutate props (for example Object.assign).
// Inspect its syntax before relying on the original prop values later in render.
function preservesBindings(node: t.Node, env: Bindings): boolean {
  let safe = true
  traverse.cheap(node, child => {
    if (child.type === 'CallExpression') {
      const callee = child.callee
      if (!isFactoryCall(callee, env) && !(callee.type === 'Identifier' && pureHelpers.has(callee.name) && !env.has(callee.name))) safe = false
    } else if (child.type === 'AssignmentExpression' || child.type === 'UpdateExpression'
      || child.type === 'NewExpression' || child.type === 'OptionalCallExpression'
      || child.type === 'TaggedTemplateExpression' || (child.type === 'UnaryExpression' && child.operator === 'delete')) {
      safe = false
    }
  })
  return safe
}

/** Inspect the returned element tree of straight-line components. Opaque code,
 * dynamic branches and components with unknown child semantics stay with the renderer. */
export function renderedAudioSources(
  design: Pick<DesignPayload, 'code' | 'props' | 'animation'>,
  pickEntry: (normalizedCode: string) => string,
) {
  const sources = new Map<string, string>()
  // Lower JSX with the same classic React factory used by DynamicDesign.
  const normalized = normalizeRemotionScopeDeclarations(design.code)
  let entry = pickEntry(normalized)
  const { code } = transform(normalized, {
    transforms: ['typescript', 'jsx'], jsxRuntime: 'classic', production: true,
  })
  const module = parse(code, { sourceType: 'unambiguous' }).program
  const components = new Map<string, Component>()
  const globals: Bindings = new Map()
  const audioTags = new Set(['Audio', 'Html5Audio'])
  let root: Component | undefined
  // Shared across component invocations so a recursive or repeatedly nested
  // helper cannot expand a small syntax tree into unbounded work.
  let budget = 12000

  function isKnownArray(node: t.Node, env: Bindings): boolean {
    if (node.type === 'Identifier' && env.get(node.name) === readOnlyArray) return true
    const value = read(node, env)?.value
    return Array.isArray(value) && Object.getPrototypeOf(value) === Array.prototype && !Object.hasOwn(value, 'map')
  }

  // A verified map's value stays opaque. Only the fact that it returns an
  // array is available to the effect check for subsequent visual children.
  function readOnlyMap(node: t.CallExpression, env: Bindings): boolean {
    const { callee, arguments: args } = node
    if (callee.type !== 'MemberExpression' || callee.computed
      || callee.property.type !== 'Identifier' || callee.property.name !== 'map'
      || args.length !== 1) return false
    const receiver = callee.object
    const source = receiver.type === 'LogicalExpression' && (receiver.operator === '??' || receiver.operator === '||')
      ? receiver.left : receiver
    if (!isKnownArray(source, env) || !readOnlyExpression(receiver, env)) return false

    const callback = args[0]
    if ((callback.type !== 'ArrowFunctionExpression' && callback.type !== 'FunctionExpression')
      || callback.async || (callback.type === 'FunctionExpression' && callback.generator)) return false
    const scope = new Map(env)
    const bindLocal = (pattern: t.Node) => {
      const locals: Bindings = new Map()
      if (!bind(pattern, undefined, locals)) return false
      for (const name of locals.keys()) scope.set(name, callbackData)
      return true
    }
    if (!callback.params.every(bindLocal)) return false
    if (callback.type === 'FunctionExpression' && callback.id) bindLocal(callback.id)
    if (callback.body.type !== 'BlockStatement') return readOnlyExpression(callback.body, scope)

    // Record all local names before checking calls, including names in the TDZ
    // which can shadow a trusted helper.
    for (const statement of callback.body.body) {
      if (statement.type === 'VariableDeclaration'
        && (statement.kind !== 'const' || !statement.declarations.every(({ id }) => bindLocal(id)))) return false
    }
    return callback.body.body.every(statement => {
      if (statement.type === 'ReturnStatement') return readOnlyExpression(statement.argument, scope)
      if (statement.type === 'IfStatement' && !statement.alternate) {
        const branch = statement.consequent
        const early = branch.type === 'BlockStatement' && branch.body.length === 1 ? branch.body[0] : branch
        return early.type === 'ReturnStatement' && readOnlyExpression(statement.test, scope)
          && readOnlyExpression(early.argument, scope)
      }
      return statement.type === 'VariableDeclaration'
        && statement.declarations.every(({ init }) => readOnlyExpression(init, scope))
    })
  }

  // A dynamic key is only an index or property read from callback data. In
  // particular, evaluating the key cannot invoke a helper or update a binding.
  function readOnlySelector(node: t.Node, env: Bindings): boolean {
    if (--budget < 0) return false
    if (node.type === 'Identifier') return env.get(node.name) === callbackData
    if (node.type === 'NumericLiteral') return true
    if (node.type === 'BinaryExpression' && node.operator === '%') {
      return readOnlySelector(node.left, env) && readOnlySelector(node.right, env)
    }
    if (node.type !== 'MemberExpression') return false
    const key = keyName(node.property, node.computed)
    if (key === 'length' && isKnownArray(node.object, env)) return readOnlyExpression(node.object, env)
    return isDataKey(key) && readOnlySelector(node.object, env)
  }

  function isComputedDataReceiver(node: t.Node, env: Bindings): boolean {
    if (node.type === 'Identifier' && env.get(node.name) === readOnlyArray) return true
    const source = read(node, env)
    if (source?.label !== 'props' && !source?.label?.startsWith('props.')) return false
    const value = source.value
    if (!value || typeof value !== 'object') return false
    const prototype = Object.getPrototypeOf(value)
    return prototype === Object.prototype || prototype === Array.prototype || prototype === null
  }

  function readOnlyExpression(node: t.Node | null | undefined, env: Bindings): boolean {
    if (--budget < 0) return false
    if (!node) return true
    const check = (child: t.Node | null | undefined) => readOnlyExpression(child, env)
    switch (node.type) {
      case 'Identifier': {
        const source = env.get(node.name)
        return source === readOnlyArray || source === callbackData || node.name === 'undefined'
          || (!!source && source.value !== factory && source.value !== components.get(node.name))
      }
      case 'StringLiteral':
      case 'NumericLiteral':
      case 'BooleanLiteral':
      case 'NullLiteral': return true
      case 'ArrayExpression': return node.elements.every(check)
      case 'ObjectExpression': return node.properties.every(field => {
        if (field.type === 'SpreadElement') return check(field.argument)
        if (field.type !== 'ObjectProperty') return false
        const key = keyName(field.key, field.computed)
        return key !== undefined && key !== '__proto__' && check(field.value)
      })
      case 'MemberExpression': {
        const key = keyName(node.property, node.computed)
        if (key !== undefined) return isDataKey(key) && check(node.object)
        // This proves the lookup has no effects. read() still leaves its
        // result unknown, so it cannot establish which audio is rendered.
        return node.computed && isComputedDataReceiver(node.object, env)
          && check(node.object) && readOnlySelector(node.property, env)
      }
      case 'UnaryExpression': return node.operator !== 'delete' && check(node.argument)
      case 'BinaryExpression':
      case 'LogicalExpression': return check(node.left) && check(node.right)
      case 'ConditionalExpression': return check(node.test) && check(node.consequent) && check(node.alternate)
      case 'TemplateLiteral': return node.expressions.every(check)
      case 'CallExpression': {
        const { callee, arguments: args } = node
        if (isFactoryCall(callee, env)) {
          const [tag, ...values] = args
          return !!tag && (tag.type === 'Identifier' || tag.type === 'StringLiteral' || isReactFragment(tag, env))
            && values.every(check)
        }
        if (callee.type === 'Identifier' && !env.has(callee.name) && pureHelpers.has(callee.name)) return args.every(check)
        if (callee.type === 'MemberExpression' && !callee.computed
          && callee.object.type === 'Identifier' && callee.object.name === 'Math' && !env.has('Math')
          && callee.property.type === 'Identifier' && mathHelpers.has(callee.property.name)) return args.every(check)
        return readOnlyMap(node, env)
      }
      default: return false
    }
  }

  function declare(declaration: t.VariableDeclaration, env: Bindings, onReadOnlyMap?: () => void) {
    if (declaration.kind !== 'const') return false
    for (const { id, init } of declaration.declarations) {
      if (env === globals && id.type === 'Identifier' && (init?.type === 'ArrowFunctionExpression' || init?.type === 'FunctionExpression')) {
        components.set(id.name, init)
        env.set(id.name, { value: init })
        continue
      }
      if (init && !preservesBindings(init, env)) {
        if (!onReadOnlyMap || id.type !== 'Identifier' || init.type !== 'CallExpression' || !readOnlyMap(init, env)) return false
        onReadOnlyMap()
        env.set(id.name, readOnlyArray)
        continue
      }
      if (env === globals && id.type === 'Identifier' && init?.type === 'ArrayExpression' && readOnlyExpression(init, env)) {
        env.set(id.name, readOnlyArray)
        continue
      }
      const source = init && isFactory(init, env) ? { value: factory } : read(init, env)
      if (!bind(id, source, env)) return false
    }
    return true
  }

  for (const statement of module.body) {
    const node = statement.type === 'ExportDefaultDeclaration' || statement.type === 'ExportNamedDeclaration'
      ? statement.declaration : statement
    if (statement.type === 'ExportDefaultDeclaration' &&
      (node?.type === 'FunctionDeclaration' || node?.type === 'ArrowFunctionExpression' || node?.type === 'FunctionExpression')) {
      root = node
      continue
    }
    if (node?.type === 'FunctionDeclaration' && node.id) {
      components.set(node.id.name, node)
      globals.set(node.id.name, { value: node })
    } else if (node?.type === 'VariableDeclaration') {
      if (!declare(node, globals)) return sources
    } else if (node?.type === 'ImportDeclaration') {
      for (const item of node.specifiers) {
        if (node.source.value === 'react' && item.local.name === 'React' && item.type !== 'ImportSpecifier') continue
        if (item.type === 'ImportSpecifier' && item.imported.type === 'Identifier'
          && item.local.name === item.imported.name
          && ((node.source.value === 'remotion' && ['Audio', 'Html5Audio', 'Sequence', 'AbsoluteFill'].includes(item.local.name))
            || (node.source.value === '@remotion/media' && item.local.name === 'Audio'))) continue
        globals.set(item.local.name, undefined)
      }
    } else if (statement.type !== 'ExportDefaultDeclaration' || node?.type !== 'Identifier') {
      return sources
    }
    if (statement.type === 'ExportDefaultDeclaration') {
      if (node?.type === 'Identifier') entry = node.name
      else return sources
    }
  }

  function render(component: Component, props: Source | undefined, frames: Frames, depth: number) {
    if (depth > 32 || --budget < 0) return
    const env = new Map(globals)
    if (component.params.length > 1 || (component.params[0] && !bind(component.params[0], props, env))) return
    if (component.body.type !== 'BlockStatement') return element(component.body, env, frames, depth)
    let mapped = false
    const markMapped = () => { mapped = true }
    for (const statement of component.body.body) {
      if (statement.type === 'ReturnStatement') {
        // An eager JSX argument could still mutate props before the audio
        // element is created. Check it before using the new map allowance.
        if (!mapped || readOnlyExpression(statement.argument, env)) {
          element(statement.argument, env, frames, depth)
        }
        return
      }
      if (statement.type !== 'VariableDeclaration' || !declare(statement, env, markMapped)) return
    }
  }

  function element(node: t.Node | null | undefined, env: Bindings, frames: Frames, depth: number): void {
    if (--budget < 0 || !node) return
    if (node.type === 'LogicalExpression' && node.operator === '&&') {
      if (read(node.left, env)?.value) element(node.right, env, frames, depth)
      return
    }
    if (node.type === 'ConditionalExpression') {
      const test = read(node.test, env)
      if (test) element(test.value ? node.consequent : node.alternate, env, frames, depth)
      return
    }
    if (node.type !== 'CallExpression') return
    if (!isFactoryCall(node.callee, env)) return
    const [tag, attributes, ...children] = node.arguments
    if (!tag) return
    const props = read(attributes, env)
    if (tag.type === 'Identifier') {
      const child = components.get(tag.name)
      if (child && env.get(tag.name)?.value === child) {
        return render(child, props, frames, depth + 1)
      }
      if (env.has(tag.name)) return
      if (audioTags.has(tag.name)) {
        const muted = property(props, 'muted')
        const volume = property(props, 'volume')
        const fields = props?.value
        if (muted?.value || volume?.value === 0) return
        if (fields instanceof Map && ((fields.has('muted') && !muted) || (fields.has('volume') && !volume))) return
        const src = property(props, 'src')
        if (typeof src?.value === 'string') sources.set(src.value, src.label || `${tag.name}.src`)
        return
      }
      if (tag.name === 'Sequence') {
        // Only descend when the sequence intersects the parent's rendered frames.
        if (attributes?.type !== 'ObjectExpression' && attributes?.type !== 'NullLiteral') return
        if (attributes.type === 'ObjectExpression' && !props) return
        const fields = props?.value as Bindings | undefined
        const from = fields?.has('from') ? fields.get('from')?.value : 0
        const duration = fields?.has('durationInFrames') ? fields.get('durationInFrames')?.value : Infinity
        if (typeof from !== 'number' || typeof duration !== 'number') return
        frames = { start: Math.max(0, frames.start - from), end: Math.min(duration, frames.end - from) }
        if (frames.end <= frames.start) return
      } else if (tag.name !== 'AbsoluteFill') return
    } else if (tag.type !== 'StringLiteral' && !isReactFragment(tag, env)) return
    for (const child of children) element(child, env, frames, depth)
  }

  root ??= components.get(entry)
  if (root) {
    const fps = design.animation?.fps || 30
    const frames = Math.max(1, Math.round(fps * (design.animation?.durationInSeconds || 1 / fps)))
    render(root, { value: design.props ?? {}, label: 'props' }, { start: 0, end: frames }, 0)
  }
  return sources
}
