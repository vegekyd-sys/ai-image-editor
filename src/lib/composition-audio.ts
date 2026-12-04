import type { DesignPayload } from '@/types'

const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
export const projectAudioIdPattern = new RegExp(`^${uuid}$`)
const refPattern = new RegExp(`^makaron-audio:(${uuid})$`)
const codeRefPattern = new RegExp("([\"'`])makaron-audio:(" + uuid + ")\\1", 'g')

export const projectAudioRef = (id: string) => `makaron-audio:${id}`

export function mapCompositionAudioValues<T>(value: T, map: (text: string) => string): T {
  if (typeof value === 'string') return map(value) as T
  if (Array.isArray(value)) return value.map(child => mapCompositionAudioValues(child, map)) as T
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, mapCompositionAudioValues(child, map)])) as T
  }
  return value
}

export function* compositionAudioStrings(value: unknown): Generator<string> {
  if (typeof value === 'string') yield value
  else if (value && typeof value === 'object') {
    for (const child of Object.values(value)) yield* compositionAudioStrings(child)
  }
}

export function compositionAudioIds(design: Pick<DesignPayload, 'code' | 'props'>): string[] {
  const ids = new Set<string>()
  if (design.code.includes('makaron-audio:')) {
    for (const match of design.code.matchAll(codeRefPattern)) ids.add(match[2])
  }
  for (const text of compositionAudioStrings(design.props)) {
    const id = refPattern.exec(text)?.[1]
    if (id) ids.add(id)
  }
  return [...ids].sort()
}

// Managed public object URLs are safe to place inside a JS/JSX literal.
export const isCompositionAudioUrl = (value: unknown): value is string =>
  typeof value === 'string' && /^https?:\/\/[\w.:[\]-]+\/[\w./%~-]+$/.test(value)

export class CompositionAudioUnavailable extends Error {
  constructor(readonly audioIds: readonly string[]) {
    super(`Project audio unavailable (${audioIds.length} track(s)). Select an available project audio track to replace any missing source.`)
  }
}

export function requireCompositionAudioSources(ids: readonly string[], sources: Record<string, string>) {
  const missing = ids.filter(id => !isCompositionAudioUrl(sources[id]))
  if (missing.length) throw new CompositionAudioUnavailable(missing)
}

/** Apply on a render copy. Keep the authored references in the draft and in its edit state. */
export function applyCompositionAudioSources<T extends Pick<DesignPayload, 'code' | 'props'>>(
  design: T, ids: readonly string[], sources: Record<string, string>,
  toRenderUrl: (url: string) => string = url => url,
): T {
  if (!ids.length) return design
  requireCompositionAudioSources(ids, sources)
  const renderUrls = new Map(ids.map(id => [id, toRenderUrl(sources[id])]))
  return {
    ...design,
    code: design.code.replace(codeRefPattern, (ref, quote, id) =>
      renderUrls.has(id) ? `${quote}${renderUrls.get(id)}${quote}` : ref),
    props: mapCompositionAudioValues(design.props, text => {
      const id = refPattern.exec(text)?.[1]
      return id ? renderUrls.get(id) ?? text : text
    }),
  }
}
