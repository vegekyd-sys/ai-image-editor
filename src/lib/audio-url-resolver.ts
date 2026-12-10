import type { SupabaseClient } from '@supabase/supabase-js'
import { toPublicStorageUrl } from '@/lib/supabase/storage'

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
const verifiableAudioExtension = /\.(mp3|wav|ogg)$/i

function mapPropStrings<T>(value: T, map: (value: string) => string): T {
  if (typeof value === 'string') return map(value) as T
  if (Array.isArray(value)) return value.map(item => mapPropStrings(item, map)) as T
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapPropStrings(item, map)])) as T
  }
  return value
}

function matchesAudioHeader(bytes: Buffer, extension: string): boolean {
  switch (extension.toLowerCase()) {
    case 'mp3':
      // MP3 may start with an ID3 tag or a MPEG Layer III frame.
      return bytes.toString('ascii', 0, 3) === 'ID3' || (bytes[0] === 0xff && (bytes[1] & 0xe6) === 0xe2)
    case 'wav':
      return bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WAVE'
    case 'ogg':
      return bytes.toString('ascii', 0, 4) === 'OggS'
    default:
      return false
  }
}

async function hasVerifiedAudioReplacement(original: string, replacement: string, extension?: string): Promise<boolean> {
  // Probe the public object URLs without forwarding Storage credentials or following redirects.
  const options = { credentials: 'omit', redirect: 'error', cache: 'no-store' } as const
  try {
    const source = await fetch(original, {
      ...options,
      headers: { Range: 'bytes=0-0' },
      signal: AbortSignal.timeout(5000),
    })
    if (source.status === 400) {
      const body = await source.json()
      if (body?.code !== 'NoSuchKey' && !(String(body?.statusCode) === '404' && body?.message === 'Object not found')) return false
    } else {
      await source.body?.cancel()
      if (source.status !== 404) return false
    }

    const target = await fetch(replacement, {
      ...options,
      ...(extension ? { headers: { Range: 'bytes=0-11' } } : { method: 'HEAD' }),
      signal: AbortSignal.timeout(5000),
    })
    const isAudio = /^audio\//i.test(target.headers.get('content-type') || '')
    if (!extension) return target.ok && isAudio
    const range = /^bytes 0-11\/(\d+)$/.exec(target.headers.get('content-range') || '')
    if (!isAudio || target.status !== 206 || !target.body || !range || Number(range[1]) < 12) {
      await target.body?.cancel()
      return false
    }

    const reader = target.body.getReader()
    const bytes = Buffer.alloc(12)
    let offset = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) return offset === bytes.length && matchesAudioHeader(bytes, extension)
        if (offset + value.length > bytes.length) return false
        bytes.set(value, offset)
        offset += value.length
      }
    } finally {
      await reader.cancel()
    }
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
  const candidates = new Map<string, { url: string; extension?: string }>()
  mapPropStrings(props, value => {
    if (!URL.canParse(value)) return value
    const url = new URL(value)
    if (value !== url.origin + url.pathname) return value
    const path = projectMediaPath.exec(url.pathname)
    if (!path) return value
    const [, owner, directory, suffix] = path
    let replacementSuffix = suffix
    let extension: string | undefined
    if (directory === 'audio' && !suffix.includes('/')) {
      if (owner !== userId) return value
      extension = verifiableAudioExtension.exec(suffix)?.[1]
      if (!extension) return value
      replacementSuffix = `audio/${suffix}`
    } else if (owner === userId || directory !== projectId || !audioExtension.test(suffix)) {
      return value
    }
    if (!origins.has(url.origin) && !origins.has(new URL(toPublicStorageUrl(value)).origin)) return value

    candidates.set(value, {
      url: `${url.origin}/storage/v1/object/public/images/${userId}/${projectId}/${replacementSuffix}`,
      extension,
    })
    return value
  })
  if (!candidates.size) return props

  const { data: project, error: projectError } = await supabase.from('projects')
    .select('id').eq('id', projectId).eq('user_id', userId).maybeSingle()
  if (projectError || project?.id !== projectId) return props

  const replacements = new Map<string, string>()
  await Promise.all([...candidates].map(async ([original, { url: replacement, extension }]) => {
    const { data, error } = await supabase.from('project_music')
      .select('audio_url')
      .eq('project_id', projectId)
      .eq('user_id', userId)
      .eq('status', 'completed')
      .eq('audio_url', replacement)
      .limit(2)
    if (!error && data?.length === 1 && data[0].audio_url === replacement
      && await hasVerifiedAudioReplacement(original, replacement, extension)) {
      replacements.set(original, replacement)
    }
  }))
  return replacements.size ? mapPropStrings(props, value => replacements.get(value) ?? value) : props
}
