import { compositionAudioStrings, projectAudioIdPattern } from './composition-audio'
import { renderedAudioSources } from './remotion-workspace-audio'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { DesignPayload } from '@/types'
import { toPublicStorageUrl } from '@/lib/supabase/storage'
import { createProjectAudioUrlChecker, readCompositionAudioSources, type ProjectAudioScope } from '@/lib/composition-audio.server'

interface ResolveResult {
  code: string
  changed: boolean
}

/**
 * Replace temporary audio URLs in design code with permanent Supabase URLs.
 * Queries project_music table to find matching tracks, then does string.replace.
 * Non-destructive: returns original code if no matches or no permanent URLs available.
 */
export async function resolveAudioUrlsInCode(
  code: string,
  projectId: string,
  supabase: SupabaseClient,
): Promise<ResolveResult> {
  if (!/https?:\/\//i.test(code)) {
    return { code, changed: false }
  }

  const { data: tracks } = await supabase
    .from('project_music')
    .select('audio_url, suno_audio_url, stream_audio_url')
    .eq('project_id', projectId)
    .eq('status', 'completed')

  if (!tracks?.length) return { code, changed: false }

  let resolved = code
  let changed = false

  for (const track of tracks) {
    const permanent = track.audio_url
    if (!permanent || !/(\.supabase\.co\/|cdn\.makaron\.app\/)/i.test(permanent)) continue

    // Replace stream URL → permanent
    if (track.stream_audio_url && track.stream_audio_url !== permanent && resolved.includes(track.stream_audio_url)) {
      resolved = resolved.split(track.stream_audio_url).join(permanent)
      changed = true
    }
    // Replace Suno temp URL → permanent
    if (track.suno_audio_url && track.suno_audio_url !== permanent && resolved.includes(track.suno_audio_url)) {
      resolved = resolved.split(track.suno_audio_url).join(permanent)
      changed = true
    }
  }

  return { code: resolved, changed }
}

/** Repair a project-local audio prop only when the original is missing and its
 * exact workspace media object exists. Existing drafts are resolved at export. */
export async function resolveExportAudioProp(
  props: Record<string, unknown> | undefined,
  projectId: string,
  userId: string,
  supabase: SupabaseClient,
): Promise<Record<string, unknown> | undefined> {
  if (typeof props?.audio !== 'string' || !URL.canParse(props.audio)) return props
  const source = new URL(props.audio)
  const bucket = supabase.storage.from('images')
  const root = new URL(bucket.getPublicUrl('').data.publicUrl)
  if (source.origin !== root.origin && source.origin !== 'https://cdn.makaron.app') return props
  const prefix = `/storage/v1/object/public/images/${userId}/${projectId}/audio/`
  if (!source.pathname.startsWith(prefix) || source.search || source.hash || source.username || source.password) return props
  const filename = source.pathname.slice(prefix.length)
  // Generated workspace media uses plain filenames. Never interpret a nested or encoded path.
  if (!/^[\w.-]+\.(wav|mp3|m4a|aac|ogg|flac)$/i.test(filename)) return props

  const original = await bucket.info(`${userId}/${projectId}/audio/${filename}`)
  if (original.error?.statusCode !== '404' && original.error?.statusCode !== 'NoSuchKey') return props

  const workspaceKey = `${userId}/workspace/${projectId}/media/${filename}`
  const { data } = await bucket.info(workspaceKey)
  if (!data?.contentType?.startsWith('audio/')) return props
  source.pathname = `/storage/v1/object/public/images/${workspaceKey}`
  return { ...props, audio: source.href }
}

const projectMediaPath = /^\/storage\/v1\/object\/public\/images\/([\w-]+)\/([\w-]+)\/((?:[\w-][\w.-]*\/)*[\w-][\w.-]*)$/
const audioExtension = /\.(?:wav|mp3|m4a|aac|ogg|opus|flac|pcm)$/i
const publicAudioProbeOptions = { redirect: 'error', cache: 'no-store' } as const

async function hasMissingStorageObjectBody(response: Response): Promise<boolean> {
  // A gateway can ignore Range even for an error. Storage's missing-key JSON
  // is tiny; stop reading larger or unrecognizable replies as inconclusive.
  const reader = response.body?.getReader()
  if (!reader) return false
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > 8192) return false
      chunks.push(chunk.value)
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  const code = body?.code ?? body?.error
  return code === 'NoSuchKey'
    || ((code == null || code === 'not_found') && String(body?.statusCode) === '404' && body?.message === 'Object not found')
}

export class MissingWorkspaceAudioError extends Error {
  constructor(sources: string[]) {
    super(`Workspace audio is missing for ${sources.join(', ')}. Patch the composition with run_code using the exact intended readable track from the Audio Index or workspace. If the track is not yet saved, persist it first and use its returned URL. Resubmit the updated draft for export.`)
  }
}

/** Inspect the same submitted revision that the worker will render. Stable IDs
 * remain in that revision; only a successfully resolved workspace URL is probed. */
export async function assertWorkspaceAudioAvailable(
  design: Pick<DesignPayload, 'code' | 'props' | 'animation'>,
  scope: ProjectAudioScope,
  getComponentName: (normalizedCode: string) => string,
): Promise<void> {
  const workspace = `/storage/v1/object/public/images/${scope.userId}/workspace/${scope.projectId}/`
  const prefixes = [`${workspace}media/`, `${workspace}audio/`]
  const includesWorkspaceAudioPrefix = (text: string) => prefixes.some(prefix => text.includes(prefix))
  const candidate = (text: string) => includesWorkspaceAudioPrefix(text) || text.includes('makaron-audio:')
  if (!candidate(design.code)) {
    let found = false
    for (const value of compositionAudioStrings(design.props)) {
      if (candidate(value)) { found = true; break }
    }
    if (!found) return
  }

  let used: Map<string, string>
  try {
    used = renderedAudioSources(design, getComponentName)
  } catch {
    return
  }

  const ids = [...used.keys()].filter(value => value.startsWith('makaron-audio:'))
    .map(value => value.slice('makaron-audio:'.length)).filter(id => projectAudioIdPattern.test(id))
  const signal = AbortSignal.timeout(3000)
  const resolved = ids.length
    ? await readCompositionAudioSources(scope, ids, signal).catch((): Record<string, string> => ({}))
    : {}
  const checks = new Map<string, string>()
  let isProjectAudio: ReturnType<typeof createProjectAudioUrlChecker> | undefined
  for (const [source, label] of used) {
    const url = source.startsWith('makaron-audio:') ? resolved[source.slice('makaron-audio:'.length)] : source
    if (!url || !includesWorkspaceAudioPrefix(url)) continue
    isProjectAudio ??= createProjectAudioUrlChecker(scope)
    if (!isProjectAudio(url)) continue
    const path = new URL(url).pathname
    const prefix = prefixes.find(prefix => path.startsWith(prefix))
    if (!prefix) continue
    const segments = path.slice(prefix.length).split('/')
    if (segments.every(segment => /^[\w-][\w.-]*$/.test(segment))) checks.set(url, label)
  }

  // All reads share a deadline, including those waiting for a free slot.
  const pending = checks.entries()
  const missing: string[] = []
  async function probe() {
    for (const [url, label] of pending) {
      if (signal.aborted) break
      if (await isWorkspaceAudioMissing(url, signal)) missing.push(label)
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, checks.size) }, probe))
  if (missing.length) throw new MissingWorkspaceAudioError(missing)
}

async function isWorkspaceAudioMissing(url: string, signal: AbortSignal): Promise<boolean> {
  try {
    const response = await fetch(url, {
      ...publicAudioProbeOptions,
      headers: { Range: 'bytes=0-0' },
      signal,
    })
    // A gateway's generic 404 is ambiguous. Require Storage's missing-object response.
    if (response.status === 404 || response.status === 400) return await hasMissingStorageObjectBody(response)
    await response.body?.cancel()
  } catch {
    // A transient read failure does not establish absence.
  }
  return false
}

function mapPropStrings<T>(value: T, map: (value: string) => string): T {
  if (typeof value === 'string') return map(value) as T
  if (Array.isArray(value)) return value.map(item => mapPropStrings(item, map)) as T
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapPropStrings(item, map)])) as T
  }
  return value
}

async function hasVerifiedAudioReplacement(original: string, replacement: string): Promise<boolean> {
  // Probe the public object URLs without forwarding Storage credentials or following redirects.
  try {
    const source = await fetch(original, {
      ...publicAudioProbeOptions,
      headers: { Range: 'bytes=0-0' },
      signal: AbortSignal.timeout(5000),
    })
    if (source.status === 400) {
      if (!await hasMissingStorageObjectBody(source)) return false
    } else {
      await source.body?.cancel()
      if (source.status !== 404) return false
    }

    const target = await fetch(replacement, { ...publicAudioProbeOptions, method: 'HEAD', signal: AbortSignal.timeout(5000) })
    return target.ok && /^audio\//i.test(target.headers.get('content-type') || '')
  } catch {
    return false
  }
}

/** Repair missing public project audio in the worker's copy using the owner's completed tracks. */
export async function resolveExportProjectAudioProps(
  props: Record<string, unknown> | undefined,
  projectId: string,
  userId: string,
  supabase: SupabaseClient,
): Promise<Record<string, unknown> | undefined> {
  if (!props || !/^[\w-]+$/.test(projectId) || !/^[\w-]+$/.test(userId)) return props
  const root = new URL(supabase.storage.from('images').getPublicUrl('').data.publicUrl)
  const origins = new Set([root.origin, 'https://cdn.makaron.app'])
  const candidates = new Map<string, string>()
  mapPropStrings(props, value => {
    if (!URL.canParse(value)) return value
    const url = new URL(value)
    if (value !== url.origin + url.pathname) return value
    const path = projectMediaPath.exec(url.pathname)
    if (!path || path[1] === userId || path[2] !== projectId || !audioExtension.test(path[3])) return value
    if (!origins.has(url.origin) && !origins.has(new URL(toPublicStorageUrl(value)).origin)) return value

    const [, , , suffix] = path
    candidates.set(value, `${url.origin}/storage/v1/object/public/images/${userId}/${projectId}/${suffix}`)
    return value
  })
  if (!candidates.size) return props

  const { data: project, error: projectError } = await supabase.from('projects')
    .select('id').eq('id', projectId).eq('user_id', userId).maybeSingle()
  if (projectError || project?.id !== projectId) return props

  const replacements = new Map<string, string>()
  await Promise.all([...candidates].map(async ([original, replacement]) => {
    const { data, error } = await supabase.from('project_music')
      .select('audio_url')
      .eq('project_id', projectId)
      .eq('user_id', userId)
      .eq('status', 'completed')
      .eq('audio_url', replacement)
      .limit(2)
    if (!error && data?.length === 1 && data[0].audio_url === replacement
      && await hasVerifiedAudioReplacement(original, replacement)) {
      replacements.set(original, replacement)
    }
  }))
  return replacements.size ? mapPropStrings(props, value => replacements.get(value) ?? value) : props
}
