import { parse } from '@babel/parser'
import traverse, { type Scope } from '@babel/traverse'
import * as t from '@babel/types'
import type { DesignPayload } from '@/types'
import { createProjectAudioUrlChecker, type ProjectAudioScope } from './composition-audio.server'
import { normalizeRemotionServerCode, pickRemotionServerComponentName } from './remotion-server'

const storagePrefix = '/storage/v1/object/public/images/'
const wavName = /^[\w-][\w.-]*\.wav$/i

function constValue(scope: Scope, node: t.Node) {
  if (!t.isIdentifier(node)) return
  const binding = scope.getBinding(node.name)
  if (binding?.kind !== 'const' || !binding.constant || !binding.path.isVariableDeclarator()) return
  const init = binding.path.node.init
  if (init) return { init, binding }
}

function isEmptyObject(node: t.Node | undefined): boolean {
  return t.isObjectExpression(node) && node.properties.length === 0
}

function compositionParam(tree: t.File, scope: Scope, componentName: string) {
  const exported = tree.program.body.find(node => t.isExportDefaultDeclaration(node))
  const declaration = exported?.declaration
  let node: t.Node | null | undefined = declaration
  if (!declaration || t.isIdentifier(declaration)) {
    const binding = scope.getProgramParent().getBinding(declaration?.name ?? componentName)
    node = binding?.path.isVariableDeclarator() ? binding.path.node.init : binding?.path.node
  }
  if (!t.isFunction(node)) return
  const param = node.params[0]
  return t.isAssignmentPattern(param) ? param.left : param
}

function isInputParam(node: t.Node, scope: Scope, param: t.Node | undefined) {
  if (!t.isIdentifier(node)) return false
  const binding = scope.getBinding(node.name)
  return binding?.kind === 'param' && binding.constant && binding.identifier === param
}

function staticKey(node: t.Node, computed: boolean) {
  if (!computed && t.isIdentifier(node)) return node.name
  if (t.isStringLiteral(node)) return node.value
}

function audioUrlAtSite(
  expression: t.Expression,
  scope: Scope,
  inputs: DesignPayload['props'],
  authoredInputs: DesignPayload['props'],
  param: t.Node | undefined,
) {
  // A URL resolved from a stable track ID or another repair keeps that resolution.
  const explicitUrl = (key: string) => inputs && authoredInputs && Object.hasOwn(inputs, key)
    && Object.hasOwn(authoredInputs, key) && inputs[key] === authoredInputs[key] ? inputs[key] : undefined

  if (t.isIdentifier(expression) && t.isObjectPattern(param)) {
    const binding = scope.getBinding(expression.name)
    const property = param.properties.find(prop => t.isObjectProperty(prop) && prop.value === binding?.identifier)
    if (binding?.constant && t.isObjectProperty(property) && !property.computed) {
      const key = staticKey(property.key, false)
      if (key !== undefined) return explicitUrl(key)
    }
  }
  if (!t.isMemberExpression(expression)) return
  const key = staticKey(expression.property, expression.computed)
  if (key === undefined) return
  if (isInputParam(expression.object, scope, param)) return explicitUrl(key)

  // Match Object.assign({}, defaults, incoming || {}) used by generated designs.
  const merged = constValue(scope, expression.object)
  if (!merged || !t.isCallExpression(merged.init)) return
  const { callee, arguments: args } = merged.init
  const mergeScope = merged.binding.path.scope
  if (!t.isMemberExpression(callee) || callee.computed || !t.isIdentifier(callee.object, { name: 'Object' })
    || !t.isIdentifier(callee.property, { name: 'assign' }) || mergeScope.getBinding('Object')) return
  if (args.length !== 3 || !isEmptyObject(args[0])) return
  const incoming = args[2]
  if (!t.isLogicalExpression(incoming, { operator: '||' }) || !t.isIdentifier(incoming.left) || !isEmptyObject(incoming.right)
    || mergeScope.getBinding(incoming.left.name)?.kind !== 'param') return
  if (inputs && Object.hasOwn(inputs, key)) {
    return isInputParam(incoming.left, mergeScope, param) ? explicitUrl(key) : undefined
  }
  if (expression.computed) return
  const defaults = constValue(mergeScope, args[1])
  if (!defaults || !t.isObjectExpression(defaults.init) || defaults.binding.referencePaths.length !== 1) return
  // A spread or computed key could override the field. A repeated key is ambiguous.
  const properties = defaults.init.properties
  if (!properties.every((prop): prop is t.ObjectProperty => t.isObjectProperty(prop) && !prop.computed)) return
  const matches = properties.filter(prop => t.isIdentifier(prop.key, { name: key }) || t.isStringLiteral(prop.key, { value: key }))
  if (matches.length !== 1) return
  const url = matches[0].value
  if (!t.isBinaryExpression(url, { operator: '+' }) || !t.isStringLiteral(url.right)) return
  const base = constValue(defaults.binding.path.scope, url.left)
  if (t.isStringLiteral(base?.init)) return base.init.value + url.right.value
}

function findAudioSite(design: DesignPayload, prefix: string, authoredInputs: DesignPayload['props'],
  isProjectAudio: ReturnType<typeof createProjectAudioUrlChecker>) {
  const { code, props } = design
  const tree = parse(code, { sourceType: 'unambiguous', plugins: ['jsx', 'typescript'], allowReturnOutsideFunction: true })
  const componentName = pickRemotionServerComponentName(normalizeRemotionServerCode(code))
  const sites: { source: string; filename: string; start: number; end: number }[] = []
  let param: t.Node | undefined
  traverse(tree, {
    Program(path) {
      param = compositionParam(tree, path.scope, componentName)
    },
    JSXOpeningElement(path) {
      const { name, attributes } = path.node
      if (!t.isJSXIdentifier(name, { name: 'Audio' })) return
      const binding = path.scope.getBinding(name.name)
      if (binding && (!binding.path.isImportSpecifier() || !t.isIdentifier(binding.path.node.imported, { name: 'Audio' })
        || !t.isImportDeclaration(binding.path.parent) || !['remotion', '@remotion/media'].includes(binding.path.parent.source.value))) return
      if (attributes.some(attr => t.isJSXSpreadAttribute(attr))) return
      const src = attributes.filter((attr): attr is t.JSXAttribute =>
        t.isJSXAttribute(attr) && t.isJSXIdentifier(attr.name, { name: 'src' }))
      if (src.length !== 1 || !t.isJSXExpressionContainer(src[0].value)) return
      const expression = src[0].value.expression
      if (!t.isExpression(expression) || expression.start == null || expression.end == null) return
      const source = audioUrlAtSite(expression, path.scope, props, authoredInputs, param)
      if (!isProjectAudio(source)) return
      const { pathname } = new URL(source)
      const filename = pathname.slice(prefix.length)
      if (pathname.startsWith(prefix) && wavName.test(filename)) {
        sites.push({ source, filename, start: expression.start, end: expression.end })
      }
    },
  })
  if (sites.length === 1) return sites[0]
}

function publicRange(url: string, range: string) {
  return fetch(url, {
    headers: { Range: range }, redirect: 'error', cache: 'no-store', credentials: 'omit',
    signal: AbortSignal.timeout(5000),
  })
}

async function isMissingObject(url: string): Promise<boolean> {
  const response = await publicRange(url, 'bytes=0-0')
  if (response.status !== 400 && response.status !== 404) {
    await response.body?.cancel()
    return false
  }
  const body = await response.json()
  if (body?.code != null) return body.code === 'NoSuchKey'
  return String(body?.statusCode) === '404' && body?.error === 'not_found' && body?.message === 'Object not found'
}

async function isReadableWav(url: string): Promise<boolean> {
  const response = await publicRange(url, 'bytes=0-11')
  if (response.status !== 206 || !/^audio\//i.test(response.headers.get('content-type') ?? '')
    || !/^bytes 0-11\/\d+$/i.test(response.headers.get('content-range') ?? '')) {
    await response.body?.cancel()
    return false
  }
  const reader = response.body?.getReader()
  if (!reader) return false
  const header = Buffer.alloc(12)
  try {
    let offset = 0
    while (offset < header.length) {
      const { done, value } = await reader.read()
      if (done || value.length > header.length - offset) return false
      header.set(value, offset)
      offset += value.length
    }
    return header.toString('latin1', 0, 4) === 'RIFF' && header.toString('latin1', 8) === 'WAVE'
  } finally {
    await reader.cancel()
  }
}

export async function repairWorkspaceAudioForExport(
  design: DesignPayload, scope: ProjectAudioScope, authoredInputs = design.props,
): Promise<DesignPayload> {
  const { projectId, userId, supabase } = scope
  if (!/^[\w-]+$/.test(userId) || !/^[\w-]+$/.test(projectId)) return design
  const projectPrefix = `${storagePrefix}${userId}/${projectId}/`
  const mediaPrefix = `${projectPrefix}media/`
  const hasDefault = /\.wav\b/i.test(design.code) && design.code.includes(projectPrefix)
  const hasExplicit = Object.values(authoredInputs ?? {}).some(value =>
    typeof value === 'string' && value.includes(mediaPrefix) && /\.wav$/i.test(value))
  if (!hasDefault && !hasExplicit) return design
  try {
    const isProjectAudio = createProjectAudioUrlChecker(scope)
    const site = findAudioSite(design, mediaPrefix, authoredInputs, isProjectAudio)
    if (!site) return design
    const { source, filename, start, end } = site
    const path = `${projectId}/media/${filename}`
    const { data: project, error: projectError } = await supabase.from('projects')
      .select('id').eq('id', projectId).eq('user_id', userId).maybeSingle()
    if (projectError || project?.id !== projectId || !await isMissingObject(source)) return design

    const { data, error } = await supabase.from('workspace_files').select('storage_url')
      .eq('user_id', userId).eq('path', path).limit(2)
    if (error || data?.length !== 1) return design
    const replacement = data[0].storage_url
    if (!isProjectAudio(replacement)
      || new URL(replacement).pathname !== `${storagePrefix}${userId}/workspace/${path}`
      || !await isReadableWav(replacement)) return design

    // Change only this Audio src. Other uses and runtime overrides keep their values.
    const expression = design.code.slice(start, end)
    const src = `((value) => value === ${JSON.stringify(source)} ? ${JSON.stringify(replacement)} : value)(${expression})`
    return { ...design, code: design.code.slice(0, start) + src + design.code.slice(end) }
  } catch {
    return design
  }
}
