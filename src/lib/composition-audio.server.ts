import { parse } from '@babel/parser'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { DesignPayload } from '@/types'
import { toPublicStorageUrl } from '@/lib/supabase/storage'
import {
  applyCompositionAudioSources, compositionAudioIds, compositionAudioStrings, isCompositionAudioUrl,
  mapCompositionAudioValues, projectAudioIdPattern, projectAudioRef,
} from './composition-audio'

export interface ProjectAudioScope {
  projectId: string
  userId: string
  supabase: SupabaseClient
}

const storagePrefix = '/storage/v1/object/public/images/'
const audioSuffix = /\.(?:wav|mp3|m4a|aac|ogg|opus|flac|pcm)$/i

export function createProjectAudioUrlChecker({ projectId, userId, supabase }: ProjectAudioScope) {
  const root = new URL(supabase.storage.from('images').getPublicUrl('').data.publicUrl)
  return (value: unknown): value is string => {
    if (!isCompositionAudioUrl(value) || !URL.canParse(value)) return false
    const url = new URL(value)
    if (value !== url.origin + url.pathname || !audioSuffix.test(url.pathname)) return false
    if (/%(?:25|2e|2f|5c)/i.test(url.pathname)) return false
    const origin = new URL(toPublicStorageUrl(value)).origin
    if (origin !== root.origin && origin !== 'https://cdn.makaron.app') return false
    return url.pathname.startsWith(`${storagePrefix}${userId}/${projectId}/`)
      || url.pathname.startsWith(`${storagePrefix}${userId}/workspace/${projectId}/`)
  }
}

interface AudioRow { id: string; audio_url: string }

async function readProjectAudioRows(scope: ProjectAudioScope, field: 'audio_url' | 'id', values: readonly string[]) {
  // Bound each filter URL, while supporting compositions that legitimately use many tracks.
  const rows: AudioRow[] = []
  const { supabase, projectId, userId } = scope
  for (let offset = 0; offset < values.length; offset += 20) {
    const { data, error, count } = await supabase.from('project_music').select('id,audio_url',
      field === 'audio_url' ? { count: 'exact' } : undefined)
      .eq('project_id', projectId).eq('user_id', userId).eq('status', 'completed')
      .in(field, values.slice(offset, offset + 20))
    if (error) throw new Error('Project audio lookup failed.', { cause: error })
    // A truncated lookup cannot prove that each URL has a unique record.
    if (count !== null && count > (data?.length ?? 0)) continue
    rows.push(...(data ?? []))
  }
  return rows
}

/** Use the same scoped lookup for the browser viewer and all server renderers. */
export async function readCompositionAudioSources(scope: ProjectAudioScope, ids: readonly string[]): Promise<Record<string, string>> {
  if (!ids.length) return {}
  const isManaged = createProjectAudioUrlChecker(scope)
  const rows = await readProjectAudioRows(scope, 'id', ids)
  return Object.fromEntries(rows.filter(row => ids.includes(row.id) && isManaged(row.audio_url))
    .map(row => [row.id, row.audio_url]))
}

export async function resolveCompositionAudioForRender<T extends Pick<DesignPayload, 'code' | 'props'>>(
  design: T, scope?: ProjectAudioScope,
): Promise<T> {
  const ids = compositionAudioIds(design)
  if (!ids.length) return design
  const sources = scope ? await readCompositionAudioSources(scope, ids) : {}
  return applyCompositionAudioSources(design, ids, sources)
}

function collectCodeAudioLiterals(code: string, isManaged: (value: unknown) => value is string) {
  const literals: { start: number; end: number; value: string }[] = []
  // The AST distinguishes source strings from comments, substring matches and executable expressions.
  if (!code.includes(storagePrefix)) return literals
  let tree
  try {
    tree = parse(code, { sourceType: 'unambiguous', plugins: ['jsx', 'typescript'], allowReturnOutsideFunction: true })
  } catch {
    return literals
  }
  function visit(value: unknown) {
    if (Array.isArray(value)) return value.forEach(visit)
    if (!value || typeof value !== 'object' || !('type' in value)) return
    const node = value as Record<string, unknown>
    const text = node.type === 'StringLiteral' ? node.value
      : node.type === 'TemplateLiteral' && Array.isArray(node.expressions) && node.expressions.length === 0
        && Array.isArray(node.quasis) ? node.quasis[0]?.value?.cooked : undefined
    if (typeof node.start === 'number' && typeof node.end === 'number' && isManaged(text)) {
      literals.push({ start: node.start + 1, end: node.end - 1, value: text })
    }
    for (const child of Object.values(node)) visit(child)
  }
  visit(tree)
  return literals
}

/** A URL can identify a track only within this owner and project, and only once. */
export function readProjectAudioIds(scope: ProjectAudioScope, values: readonly string[]) {
  return uniqueAudioIds(scope, new Set(values.filter(createProjectAudioUrlChecker(scope))))
}

async function uniqueAudioIds(scope: ProjectAudioScope, urls: Set<string>) {
  const rows = await readProjectAudioRows(scope, 'audio_url', [...urls])
  const byUrl = new Map<string, string | null>()
  for (const { id, audio_url } of rows) {
    if (projectAudioIdPattern.test(id) && urls.has(audio_url)) {
      byUrl.set(audio_url, byUrl.has(audio_url) ? null : id)
    }
  }
  return byUrl
}

/** Upgrade only exact, unambiguous matches to completed managed audio in this project. */
export async function bindCompositionAudioForSave<T extends Pick<DesignPayload, 'code' | 'props'>>(
  design: T, scope: ProjectAudioScope,
): Promise<T> {
  let check: ReturnType<typeof createProjectAudioUrlChecker> | undefined
  const isManaged = (value: unknown): value is string => typeof value === 'string'
    && value.includes(storagePrefix) && audioSuffix.test(value)
    && (check ??= createProjectAudioUrlChecker(scope))(value)
  const urls = new Set<string>()
  for (const text of compositionAudioStrings(design.props)) {
    if (isManaged(text)) urls.add(text)
  }
  const literals = collectCodeAudioLiterals(design.code, isManaged)
  literals.forEach(({ value }) => urls.add(value))
  if (!urls.size) return design
  const byUrl = await uniqueAudioIds(scope, urls)
  if (![...byUrl.values()].some(Boolean)) return design
  let code = design.code
  for (const { start, end, value } of literals.sort((a, b) => b.start - a.start)) {
    const id = byUrl.get(value)
    if (id) code = code.slice(0, start) + projectAudioRef(id) + code.slice(end)
  }
  return { ...design, code, props: mapCompositionAudioValues(design.props, text => {
    const id = byUrl.get(text)
    return id ? projectAudioRef(id) : text
  }) }
}
