import type { SupabaseClient } from '@supabase/supabase-js'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { createWriteStream, openAsBlob } from 'node:fs'
import { mkdtemp, rm, statfs } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import type { ReadableStream } from 'node:stream/web'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import { findFfmpeg } from './ffmpeg-runtime'
import { isEvolinkVideoSource } from './evolink-video-source'
import { parseOwnedStorageObject, toPublicStorageUrl } from './supabase/storage'

function originalPath(userId: string, source: string) {
  const key = createHash('sha256').update(source).digest('hex')
  return `${userId}/originals/videos/evolink-${key}.mp4`
}

const pending = new Map<string, Promise<string>>()

// One original per owner, reusable by independent render copies. It must survive changes to render FPS, recipe, and cache lifetime.
export async function storeEvolinkVideo(
  admin: SupabaseClient, userId: string, source: string, parent?: AbortSignal,
): Promise<string> {
  if (!isEvolinkVideoSource(source)) throw new Error('Unsupported video source')
  const path = originalPath(userId, source)
  const active = pending.get(path)
  if (active) return active
  const operation = storeOriginal(admin, userId, path, source, parent)
  pending.set(path, operation)
  try { return await operation } finally { pending.delete(path) }
}

async function storeOriginal(admin: SupabaseClient, userId: string, path: string, source: string, parent?: AbortSignal) {
  const bucket = admin.storage.from('images')
  const publicUrl = () => toPublicStorageUrl(bucket.getPublicUrl(path).data.publicUrl)
  if ((await bucket.exists(path)).data) return publicUrl()
  // Older snapshots used a random snapshot ID. The owner and the full provider
  // URL must both match, and the pointed-to object must still be readable.
  const { data } = await admin.from('snapshots').select('video_meta,projects!inner(user_id)')
    .eq('projects.user_id', userId).eq('type', 'video').eq('video_meta->>providerUrl', source)
    .eq('video_meta->>status', 'completed').neq('video_meta->>videoUrl', source)
    // Several historical polls may each have stored the same bytes. Pick a stable original.
    .order('created_at', { ascending: true }).order('id', { ascending: true }).limit(20)
  for (const { video_meta: meta } of data || []) {
    if (meta?.taskId?.startsWith('remotion-export-') || !meta?.videoUrl) continue
    const url = parseOwnedStorageObject(meta.videoUrl)
    const prefix = '/storage/v1/object/public/images/'
    if (!url?.pathname.startsWith(prefix + userId + '/') || url.search || url.hash) continue
    const oldPath = url.pathname.slice(prefix.length)
    if (/^[a-zA-Z0-9_./-]+[.]mp4$/.test(oldPath) && (await bucket.exists(oldPath)).data) {
      return toPublicStorageUrl(bucket.getPublicUrl(oldPath).data.publicUrl)
    }
  }
  const dir = await mkdtemp(join(tmpdir(), 'evolink-source-'))
  try {
    const file = join(dir, 'original.mp4')
    const disk = await statfs(dir)
    const limit = Math.min(2 * 1024 ** 3, disk.bavail * disk.bsize - 32 * 1024 ** 2)
    const timeout = AbortSignal.timeout(180_000)
    const signal = parent ? AbortSignal.any([parent, timeout]) : timeout
    const res = await fetch(source, { signal, redirect: 'manual' })
    const length = Number(res.headers.get('content-length'))
    if (res.status !== 200 || !res.body || length > limit || res.headers.has('content-range')) {
      await res.body?.cancel()
      throw new Error(`Video source unavailable (HTTP ${res.status})`)
    }
    let bytes = 0
    await pipeline(Readable.fromWeb(res.body as ReadableStream<Uint8Array>), async function* (chunks) {
      for await (const chunk of chunks) {
        bytes += chunk.length
        if (bytes > limit) throw new Error('Video exceeds storage staging budget')
        yield chunk
      }
    }, createWriteStream(file), { signal })
    if (!bytes || (length > 0 && bytes !== length)) throw new Error('Incomplete video source')
    // Validate locally, including all audio, without transcoding the stored bytes.
    const blob = await openAsBlob(file, { type: 'video/mp4' })
    if (await blob.slice(4, 8).text() !== 'ftyp') throw new Error('Expected MP4 source')
    await promisify(execFile)(await findFfmpeg(), [
      '-nostdin', '-v', 'error', '-xerror', '-protocol_whitelist', 'file,pipe', '-f', 'mov',
      '-i', file, '-map', '0:V:0', '-map', '0:a?', '-c', 'copy', '-f', 'null', '-',
    ], { signal, timeout: 60_000 })
    const { error } = await bucket.upload(path, blob, { contentType: 'video/mp4', upsert: false })
    // Another worker can win the immutable upload between exists() and upload().
    if (!(await bucket.exists(path)).data) throw new Error(error ? 'Video storage upload failed' : 'Video storage verification failed')
    return publicUrl()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
