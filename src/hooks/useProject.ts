'use client'

import { restoreProjectSnapshot, type OpeningLayerProject } from '@/lib/editor/project-snapshot';
import { isLayerSnapshot, preloadLayerImages } from '@/lib/editor/layer-preview';
import { hasCompleteRasterLayerManifest } from '@/lib/layerize-design';
import { queueEditableSave } from '@/lib/editor/editable-save-queue';
import { historyUnsetProps } from '@/lib/editor/design-edit-history';
import { useRef, useCallback } from 'react'
import { SupabaseClient } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/client'
import { uploadImage } from '@/lib/supabase/storage'
import { DesignPayload, Snapshot, Message, Tip, DbSnapshot, DbMessage, ProjectAnimation, VideoMeta } from '@/types'
import { groupWebSearchSourcesByMessage } from '@/lib/web-citations'
import { createPersistedEditableDesign } from '@/lib/editor/editable-persistence'
import { cacheProjectData, getCachedProjectData } from '@/lib/imageCache'
import { restoreImageGenerationHistory } from '@/lib/editor/image-generation-history'

interface LoadedProject {
  ownerId: string | null
  isPublic: boolean
  musicRows: Array<{ suno_task_id: string; track_index: number; audio_url: string | null; duration: number | null; title: string | null; tags: string | null; status: string }>
  snapshots: Snapshot[]
  messages: Message[]
  title: string
  animations: ProjectAnimation[]
  timelineVersion: number
}

const MAX_UPLOAD_ATTEMPTS = 3

type ProjectReadResult = { status: number; error: { code?: string; message: string } | null }

async function readProjectResource<T extends ProjectReadResult>(
  resource: string,
  query: () => PromiseLike<T>,
  signal?: AbortSignal,
): Promise<T> {
  signal?.throwIfAborted()
  let result = await query()
  if (result.error && !signal?.aborted && (
    result.status >= 500 || result.status === 408 || result.error.code === '57014' ||
    (result.status === 0 && /fetch|network|load failed/i.test(result.error.message))
  )) {
    console.warn('[project-load] retrying read', { resource, status: result.status, code: result.error.code })
    await new Promise(resolve => setTimeout(resolve, 300))
    signal?.throwIfAborted()
    result = await query()
  }
  if (result.error) {
    const code = result.error.code || result.error.message
    throw new Error(`Project read failed (${resource}, HTTP ${result.status}): ${code}`, { cause: result.error })
  }
  return result
}

export function useProject(projectId: string, userId: string) {
  const supabaseRef = useRef<SupabaseClient | null>(null)
  const uploadAttemptsRef = useRef<Map<string, number>>(new Map())

  function getSupabase() {
    if (!supabaseRef.current) {
      supabaseRef.current = createClient()
    }
    return supabaseRef.current
  }

  // --- Load ---

  const loadProject = useCallback(async (onDesignsLoaded?: (snapshots: Snapshot[], messages: Message[]) => void, initialSnapshotId?: string | null, options?: { opening: () => OpeningLayerProject | null; signal: AbortSignal }): Promise<LoadedProject> => {
    const supabase = getSupabase()

    function cancellable<T extends { abortSignal(signal: AbortSignal): unknown }>(query: T): T {
      if (options) query.abortSignal(options.signal)
      return query
    }
    function requiredRead<T extends ProjectReadResult>(resource: string, query: () => PromiseLike<T>) {
      return readProjectResource(resource, query, options?.signal)
    }
    const [snapshotsRes, messagesRes, projectRes, agentMediaEventsRes, musicRes] = await Promise.all([
      requiredRead('snapshots', () => cancellable(supabase.from('snapshots').select('*').eq('project_id', projectId).order('sort_order', { ascending: true }))),
      requiredRead('messages', () => cancellable(supabase.from('messages').select('*').eq('project_id', projectId).order('created_at', { ascending: true }))),
      requiredRead('projects', () => cancellable(supabase.from('projects').select('title, timeline_version, user_id, is_public').eq('id', projectId)).maybeSingle()),
      cancellable(supabase.from('agent_events').select('type, data, created_at, seq, run_id').eq('project_id', projectId)
        .in('type', ['preview_frame_captured', 'source', 'tool_call', 'image']).order('created_at', { ascending: true })),
      cancellable(supabase.from('project_music').select('suno_task_id, track_index, audio_url, duration, title, tags, status')
        .eq('project_id', projectId).order('created_at', { ascending: true })),
    ])

    const timelineVersion: number = (projectRes.data as Record<string, unknown>)?.timeline_version as number ?? 1

    // Only load project_animations for v1 projects (v2 stores videos as snapshots)
    const animationRes = timelineVersion < 2
      ? await cancellable(supabase
          .from('project_animations')
          .select('id, video_url, prompt, snapshot_urls, status, piapi_task_id, created_at')
          .eq('project_id', projectId)
          .in('status', ['completed', 'processing'])
          .order('created_at', { ascending: false }))
      : { data: [] }

    const dbSnapshots: DbSnapshot[] = snapshotsRes.data ?? []
    const dbMessages: DbMessage[] = messagesRes.data ?? []
    const previewImagesByMessage = new Map<string, string[]>()
    const previewCaptionsByMessage = new Map<string, string[]>()
    const agentMediaEvents = agentMediaEventsRes.data ?? []
    const sourcesByMessage = groupWebSearchSourcesByMessage(
      agentMediaEvents.filter(event => event.type === 'source'),
    )
    for (const event of agentMediaEvents) {
      if (event.type !== 'preview_frame_captured') continue
      const data = event.data as Record<string, unknown> | null
      const messageId = typeof data?.messageId === 'string' ? data.messageId : ''
      const workspaceUrl = typeof data?.workspaceUrl === 'string' ? data.workspaceUrl : ''
      const caption = typeof data?.caption === 'string' ? data.caption : ''
      if (!messageId || !workspaceUrl) continue
      previewImagesByMessage.set(messageId, [
        ...(previewImagesByMessage.get(messageId) ?? []),
        workspaceUrl,
      ])
      previewCaptionsByMessage.set(messageId, [
        ...(previewCaptionsByMessage.get(messageId) ?? []),
        caption,
      ])
    }

    const snapshots: Snapshot[] = restoreImageGenerationHistory(dbSnapshots.map(restoreProjectSnapshot), agentMediaEvents)

    // Publish posters and history first; persisted compositions hydrate independently.
    // Public viewers must read the owner workspace, never their own workspace.
    const projectOwnerId = (projectRes.data as Record<string, unknown>)?.user_id as string | undefined
    const resolvedUserId = projectOwnerId || (() => {
      // Extract userId (UUID) from any snapshot's image_url — skip non-user paths like /images/skills/
      const uuidRe = /\/images\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\//
      for (const s of dbSnapshots) {
        if (!s.image_url) continue
        const match = s.image_url.match(uuidRe)
        if (match) return match[1]
      }
      return ''
    })()
    const openingSnapshot = snapshots.find(s => s.id === initialSnapshotId) ?? snapshots.at(-1)
    const openingLayers = isLayerSnapshot(openingSnapshot)
    if (openingLayers) {
      void import('@/components/RemotionRenderer').catch(() => {})
      void import('@/components/DesignOverlay').catch(() => {})
    }
    const designsReady = Promise.all(snapshots.map(async (snap) => {
      const dp = snap.designPath
      if (!dp || !resolvedUserId) return
      try {
        const entry = options?.opening()
        let design: unknown | null = entry?.projectId === projectId && entry.ownerId === resolvedUserId &&
          entry.snapshotId === snap.id && entry.designPath === dp ? entry.design : null
        const storagePath = `${resolvedUserId}/workspace/${dp}`
        const { data: urlData } = supabase.storage.from('images').getPublicUrl(storagePath)
        if (!design && urlData?.publicUrl) {
          // Cache-bust: design JSON is updated in-place via upsert, CDN caches stale version
          const bustUrl = `${urlData.publicUrl}?t=${Date.now()}`
          const res = await fetch(bustUrl, { signal: AbortSignal.timeout(5000) }).catch(() => null)
          if (res?.ok) {
            design = await res.json()
          }
        }
        if (!design) {
          const fallbackRes = await fetch(
            `/api/workspace/read?projectId=${encodeURIComponent(projectId)}&path=${encodeURIComponent(dp)}`,
            { signal: AbortSignal.timeout(5000) },
          )
          if (fallbackRes.ok) {
            const payload = await fallbackRes.json()
            if (typeof payload?.content === 'string') {
              design = JSON.parse(payload.content)
            }
          }
        }
        if (design) {
          const opening = snap === openingSnapshot && openingLayers
          if (opening) preloadLayerImages(design as DesignPayload)
          if (hasCompleteRasterLayerManifest(design)) {
            snap.design = design
          } else {
            const { normalizeLoadedDesignManifest } = await import('@/lib/editor/loaded-design-manifest')
            snap.design = normalizeLoadedDesignManifest(design)
          }
          if (snap === openingSnapshot && snap.design && (opening || snapshots.length > 1)) onDesignsLoaded?.([{ ...snap }], [])
        }
      } catch (e) {
        console.warn('Failed to load design from workspace:', dp, e)
      }
      if (!snap.design) snap.designLoadFailed = true
    }))

    // Background: resolve expired audio/video URLs in design code (non-blocking, re-save for next load)
    void designsReady.then(async () => {
      if (!userId || userId !== projectOwnerId || !snapshots.some(s => s.design?.code)) return
      const [{ resolveAudioUrlsInCode }, { resolveVideoUrlsInCode }] = await Promise.all([
        import('@/lib/audio-url-resolver'), import('@/lib/video-url-resolver'),
      ])
      for (const snap of snapshots) {
        if (!snap.design?.code) continue
        try {
          let { code, changed } = await resolveAudioUrlsInCode(snap.design.code, projectId, supabase)
          const video = await resolveVideoUrlsInCode(code, projectId, supabase)
          if (video.changed) { code = video.code; changed = true }
          if (!changed) continue
          snap.design = { ...snap.design, code }
          const dp = snap.designPath
          if (dp && resolvedUserId) {
            const designJson = JSON.stringify(snap.design)
            const storagePath = `${resolvedUserId}/workspace/${dp}`
            await supabase.storage.from('images').upload(storagePath, new Blob([designJson], { type: 'application/json' }), { upsert: true })
            console.log(`🔗 [url-resolve] updated ${dp}`)
          }
        } catch (e) {
          console.warn('[url-resolve] failed for snapshot:', snap.id, e)
        }
      }
    }).catch(e => console.warn('[url-resolve] failed:', e))

    const buildMessages = (): Message[] => dbMessages.map((m) => {
      // Restore inline image + design: find the snapshot linked to this message
      // Try by messageId first, then by has_image flag matching any snapshot with this message_id
      const linkedSnapshots = m.has_image ? snapshots.filter(s => s.messageId === m.id) : []
      const linkedSnapshot = linkedSnapshots[0]
      return {
        id: m.id,
        role: m.role,
        content: m.content,
        timestamp: new Date(m.created_at).getTime(),
        projectId: m.project_id,
        ...(linkedSnapshot && m.role === 'assistant' ? { image: linkedSnapshot.image } : {}),
        ...(linkedSnapshots.length && m.role === 'user' ? { editInputImages: linkedSnapshots.map(s => s.image) } : {}),
        ...(previewImagesByMessage.has(m.id) ? { images: previewImagesByMessage.get(m.id) } : {}),
        ...(previewCaptionsByMessage.has(m.id) ? { imageCaptions: previewCaptionsByMessage.get(m.id) } : {}),
        ...(sourcesByMessage.has(m.id) ? { sources: sourcesByMessage.get(m.id) } : {}),
        ...(linkedSnapshot?.design ? { design: linkedSnapshot.design } : {}),
      }
    })

    const messages = buildMessages()
    if (snapshots.some(s => s.designPath)) {
      void designsReady.then(() => {
        const hydrated = snapshots.map(s => ({ ...s }))
        const messages = buildMessages()
        if (userId === projectOwnerId) cacheProjectData(projectId, hydrated, messages, projectRes.data?.title ?? 'Untitled')
        onDesignsLoaded?.(hydrated, messages)
      })
    }

    const animations: ProjectAnimation[] = (animationRes.data ?? []).map((row: Record<string, unknown>) => {
      const taskId = (row.piapi_task_id as string) ?? null;
      const videoModel = taskId?.startsWith('mr-wan30-prime-pro-') || taskId?.startsWith('mr-wan30-prime-')
        ? 'wan-3.0-prime'
        : taskId?.startsWith('mr-wan30-pro-') || taskId?.startsWith('mr-wan30-')
          ? 'wan-3.0'
          : taskId?.startsWith('task-unified-') || taskId?.startsWith('cgt-')
            ? 'seedance'
            : taskId?.startsWith('xai-')
              ? 'grok'
              : taskId?.startsWith('google-omni-')
                ? 'google-omni'
                : taskId?.startsWith('minimax-h3-')
                  ? 'minimax-h3'
                  : taskId?.startsWith('fal-h3max-reference-')
                    ? 'fal-h3-max'
                    : taskId?.startsWith('fal-h3max-')
                    ? 'minimax-h3-max'
                    : taskId?.startsWith('sync3-')
                      ? 'sync-lipsync-v3'
                      : 'kling';
      return {
        id: row.id as string,
        projectId,
        taskId,
        videoUrl: (row.video_url as string) ?? null,
        prompt: (row.prompt as string) ?? '',
        snapshotUrls: (row.snapshot_urls as string[]) ?? [],
        status: row.status as ProjectAnimation['status'],
        createdAt: row.created_at as string,
        videoModel,
      };
    })

    // Hydration owns the internal objects above. Do not mutate snapshots already
    // handed to React: that hides the update from memoized canvas derivations.
    return { ownerId: projectOwnerId ?? null, isPublic: projectRes.data?.is_public === true, musicRows: musicRes.data ?? [], snapshots: snapshots.map(snapshot => ({ ...snapshot })), messages, title: projectRes.data?.title ?? 'Untitled', animations, timelineVersion }
  }, [projectId, userId])

  // --- Write ---

  const saveSnapshot = useCallback((snapshot: Snapshot, sortOrder: number, onUploaded?: (imageUrl: string) => void) => {
    return Promise.resolve().then(async () => {
      try {
        const supabase = getSupabase()

        let imageUrl: string | null = null

        // Video snapshots have no image to upload — poster is captured later by ImageCanvas
        const isVideoSnapshot = snapshot.type === 'video'

        if (!isVideoSnapshot) {
          if (snapshot.image.startsWith('http')) {
            imageUrl = snapshot.image
          } else {
            const filename = `snapshot-${snapshot.id}.jpg`
            imageUrl = await uploadImage(
              supabase,
              userId,
              projectId,
              filename,
              snapshot.image,
            )
          }

          if (!imageUrl) {
            console.warn('Failed to upload snapshot image')
            return false
          }
        }

        // Persist design code to workspace if present
        let designPath: string | null = null
        if (snapshot.design?.code) {
          designPath = `code/${snapshot.id}.json`
          const designJson = JSON.stringify(createPersistedEditableDesign(snapshot.design))
          const bucket = supabase.storage.from('images')
          const storagePath = `${userId}/workspace/${designPath}`
          await bucket.upload(storagePath, new Blob([designJson], { type: 'application/json' }), { upsert: true })
        }

        // Upsert snapshot row (upsert handles React StrictMode double-invoke)
        // Don't overwrite message_id if DualWriter already set it (DualWriter's ID matches messages table)
        const { data: existing } = await supabase.from('snapshots').select('message_id, video_meta').eq('id', snapshot.id).maybeSingle()
        const messageId = existing?.message_id || snapshot.messageId
        const existingVideoMeta = existing?.video_meta as VideoMeta | null | undefined
        const videoMeta = existingVideoMeta?.status === 'completed' && snapshot.videoMeta?.status === 'processing'
          ? existingVideoMeta
          : snapshot.videoMeta

        const { error } = await supabase.from('snapshots').upsert({
          id: snapshot.id,
          project_id: projectId,
          image_url: imageUrl || '',
          tips: snapshot.tips,
          message_id: messageId,
          sort_order: sortOrder,
          ...(snapshot.description ? { description: snapshot.description } : {}),
          ...(snapshot.type ? { type: snapshot.type } : {}),
          ...(designPath ? { design_path: designPath } : {}),
          ...(videoMeta ? { video_meta: videoMeta } : {}),
          ...(snapshot.metadata ? { metadata: snapshot.metadata } : {}),
        }, { onConflict: 'id' })

        if (error) throw error
        // Clients may now reference this URL in the server-side timeline.
        if (imageUrl) onUploaded?.(imageUrl)

        // Touch project updated_at so projects page stale-check detects the change
        await supabase.from('projects').update({ updated_at: new Date().toISOString() }).eq('id', projectId)
        return true
      } catch (err) {
        console.warn('saveSnapshot error:', err)
        return false
      }
    })
  }, [projectId, userId])

  const saveDesignProps = useCallback(async (
    snapshotId: string,
    design: import('@/types').DesignPayload,
    options: { propsOnly?: boolean; revision?: number } = {},
  ) => queueEditableSave(`${projectId}:${snapshotId}`, async () => {
    const response = await fetch(
      `/api/projects/${encodeURIComponent(projectId)}/snapshots/${encodeURIComponent(snapshotId)}/design`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        keepalive: options.propsOnly === true,
        body: JSON.stringify(options.propsOnly
          ? { props: design.props || {}, revision: options.revision, unsetProps: historyUnsetProps(design.props || {}) }
          : { design: createPersistedEditableDesign(design) }),
      },
    )
    if (!response.ok) {
      const payload = await response.json().catch(() => ({})) as { error?: string }
      throw new Error(payload.error || `Composition save failed (${response.status})`)
    }

    const cached = await getCachedProjectData(projectId)
    if (cached) {
      cacheProjectData(
        projectId,
        cached.snapshots.map((snapshot: Snapshot) => (
          snapshot.id === snapshotId ? { ...snapshot, design } : snapshot
        )),
        cached.messages,
        cached.title,
      )
    }
  }), [projectId])

  const saveMessage = useCallback((message: Message) => {
    Promise.resolve().then(async () => {
      try {
        const supabase = getSupabase()
        const { error } = await supabase.from('messages').upsert({
          id: message.id,
          project_id: projectId,
          role: message.role,
          content: message.content,
          has_image: !!message.image || (message.role === 'user' && !!message.editInputImages?.length),
        }, { onConflict: 'id' })
        if (error) console.warn('saveMessage error:', error)
      } catch (err) {
        console.warn('saveMessage error:', err)
      }
    })
  }, [projectId])

  const updateTips = useCallback((snapshotId: string, tips: Tip[]) => {
    Promise.resolve().then(async () => {
      try {
        const supabase = getSupabase()

        // Upload base64 preview images to Storage, replace with URLs

        const tipsForDb = await Promise.all(tips.map(async ({ previewStatus, ...rest }) => {

          // Already a Storage URL — keep it
          if (rest.previewImage && rest.previewImage.startsWith('http')) {
            return rest
          }

          // Base64 preview — upload to Storage
          if (rest.previewImage && rest.previewImage.startsWith('data:')) {
            const hash = Array.from(rest.editPrompt)
              .reduce((h, c) => ((h << 5) - h + c.charCodeAt(0)) | 0, 0)
              .toString(36).replace('-', 'n')
            const filename = `preview-${snapshotId}-${hash}.jpg`

            // Skip if already failed too many times
            const attempts = uploadAttemptsRef.current.get(filename) ?? 0
            if (attempts >= MAX_UPLOAD_ATTEMPTS) {

              const { previewImage, ...noPreview } = rest
              return noPreview
            }

            uploadAttemptsRef.current.set(filename, attempts + 1)
            const imageUrl = await uploadImage(supabase, userId, projectId, filename, rest.previewImage)
            if (imageUrl) {
              uploadAttemptsRef.current.delete(filename) // reset on success
              return { ...rest, previewImage: imageUrl }
            }
            // Upload failed — strip base64 (too large for jsonb)

            const { previewImage: _stripped, ...noPreview } = rest
            return noPreview
          }

          // No preview — save metadata only
          return rest
        }))

        const { error } = await supabase
          .from('snapshots')
          .update({ tips: tipsForDb })
          .eq('id', snapshotId)
        if (error) console.warn('updateTips error:', error)
      } catch (err) {
        console.warn('updateTips error:', err)
      }
    })
  }, [projectId, userId])

  const updateCover = useCallback((imageUrl: string) => {
    Promise.resolve().then(async () => {
      try {
        const supabase = getSupabase()
        const { error } = await supabase
          .from('projects')
          .update({ cover_url: imageUrl, updated_at: new Date().toISOString() })
          .eq('id', projectId)
        if (error) console.warn('updateCover error:', error)
      } catch (err) {
        console.warn('updateCover error:', err)
      }
    })
  }, [projectId])

  const updateDescription = useCallback((snapshotId: string, description: string) => {
    Promise.resolve().then(async () => {
      try {
        const supabase = getSupabase()
        const { error } = await supabase
          .from('snapshots')
          .update({ description })
          .eq('id', snapshotId)
        if (error) console.warn('updateDescription error:', error)
      } catch (err) {
        console.warn('updateDescription error:', err)
      }
    })
  }, [])

  const updateTitle = useCallback((title: string) => {
    Promise.resolve().then(async () => {
      try {
        const supabase = getSupabase()
        const { error } = await supabase
          .from('projects')
          .update({ title, updated_at: new Date().toISOString() })
          .eq('id', projectId)
        if (error) console.warn('updateTitle error:', error)
      } catch (err) {
        console.warn('updateTitle error:', err)
      }
    })
  }, [projectId])

  return {
    loadProject,
    saveSnapshot,
    saveMessage,
    updateTips,
    updateDescription,
    updateCover,
    updateTitle,
    saveDesignProps,
  }
}
