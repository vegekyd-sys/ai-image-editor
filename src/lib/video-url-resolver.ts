import { isEvolinkVideoSource } from './evolink-video-source'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { DesignPayload, VideoMeta } from '@/types'
import { parseOwnedStorageObject } from './supabase/storage'

type Props = DesignPayload['props']
const token = /https?:\/\/[^\s"'`<>)}\]]+/g

// A render copy may have a completely different timeline, including earlier full exports.
// Never infer media identity from the order of snapshots or replace a prefix of a signed URL.
export async function resolveVideoUrlsInCode(
  code: string, projectId: string, supabase: SupabaseClient, props?: Props, verifyOriginals = false,
): Promise<{code: string; props?: Props; changed: boolean}> {
  const original = {code, props, changed: false}
  const references = new Set<string>()
  function collect(value: unknown): void {
    if (typeof value === 'string') {
      for (const [url] of value.matchAll(token)) {
        // The export worker verifies storage existence before using even a matching alias.
        if (verifyOriginals && isEvolinkVideoSource(url)) continue
        if (/\.(mp4|mov|webm|m4v)(?:[?#]|$)/i.test(url) && !parseOwnedStorageObject(url)) references.add(url)
      }
    } else if (value && typeof value === 'object') Object.values(value).forEach(collect)
  }
  collect(code)
  collect(props)
  if (!references.size) return original

  const { data } = await supabase.from('snapshots').select('video_meta')
    .eq('project_id', projectId).eq('type', 'video').order('sort_order', {ascending: true})
  const matches = new Map<string, string>()
  for (const snap of data || []) {
    const meta = snap.video_meta as VideoMeta | null
    if (!meta?.providerUrl || !meta.videoUrl || !references.has(meta.providerUrl)
      || meta.taskId?.startsWith('remotion-export-') || meta.status === 'failed') continue
    const object = parseOwnedStorageObject(meta.videoUrl)
    if (object?.pathname.startsWith('/storage/v1/object/public/images/') && !object.search && !object.hash) {
      matches.set(meta.providerUrl, meta.videoUrl)
    }
  }
  if (!matches.size) return original

  function replace(value: unknown): unknown {
    if (typeof value === 'string') return value.replace(token, url => matches.get(url) ?? url)
    if (Array.isArray(value)) return value.map(replace)
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k,v]) => [k, replace(v)]))
    return value
  }
  return {code: replace(code) as string, props: replace(props) as Props, changed: true}
}
