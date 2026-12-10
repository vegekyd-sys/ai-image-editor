import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import path from 'path'
import { prepareRemotionCodeForSandbox } from '@/lib/remotion-server'

const root = path.resolve(__dirname, '..')

function read(rel: string) {
  return readFileSync(path.join(root, rel), 'utf8')
}

describe('Remotion preview playback contract', () => {
  it('keeps the media runtime that supports Remotion playback and export', () => {
    const evalSource = read('src/lib/evalRemotionJSX.ts')
    const rendererSource = read('src/components/RemotionRenderer.tsx')
    const uploadSource = read('src/lib/video-upload.ts')

    expect(evalSource).toContain("import { Audio, Video } from '@remotion/media'")
    expect(evalSource).toContain('Audio, Video')
    expect(evalSource).toContain('Sequence: AutoPremountSequence')
    expect(evalSource).toContain('normalizeRemotionScopeDeclarations(code)')
    expect(evalSource).toContain('pickRemotionComponentName(src)')

    expect(rendererSource).toContain('playerRef.current?.pause()')
    expect(rendererSource).toContain('const setPlayerRef = useCallback')
    expect(rendererSource).toContain('ref={setPlayerRef}')
    expect(rendererSource).toContain('publishes the Player synchronously')
    expect(rendererSource).toContain('const component = evalRemotionJSX(code, options)')
    expect(rendererSource).toContain('if (component) return component;\n  await preloadBabel();')
    expect(rendererSource).toContain("editableTransformMode: 'proxy'")
    expect(rendererSource).toContain("evaluateBrowserDesign(prepared.code, source === 'player' ? 'preview' : 'render')")
    expect(evalSource).toContain("export type BrowserVideoRuntime = 'preview' | 'render'")
    expect(evalSource).toContain("const isPreviewRuntime = options.videoRuntime === 'preview'")
    expect(evalSource).toContain('? CompatiblePreviewVideo')
    expect(evalSource).toContain('createEditableReactRuntime(React, videoComponent, [CompatibleHtml5Video])')
    expect(evalSource).toContain('Video: videoComponent')
    expect(evalSource).toContain('OffthreadVideo: videoComponent')
    expect(evalSource).toContain('Sequence: isPreviewRuntime ? PreviewSequence : AutoPremountSequence')
    expect(evalSource).toContain('onCanPlay: handleCanPlay')
    expect(evalSource).toContain('onLoadedData: handleLoadedData')
    expect(evalSource).toContain('video.currentTime + 1 / (fps * 4) < minimumRevealTime')
    expect(evalSource).toContain('() => getPreviewMediaProxySource(src)')
    expect(evalSource).toContain("type PreviewVideoSourcePhase = 'direct' | 'proxy' | 'direct-retry'")
    expect(evalSource).toContain("const previewSrc = sourcePhase === 'proxy' ? proxyFallbackSrc : src")
    expect(evalSource).toContain('advanceSourceFallback()')
    expect(evalSource).toContain("current === 'direct' ? 'proxy' : 'direct-retry'")
    expect(evalSource).toContain("sourcePhase === 'direct-retry'")
    expect(evalSource).not.toContain('scheduleMediaRetry()')
    expect(evalSource).not.toContain('video.load()')
    expect(evalSource).toContain('(containsVideo && (props.from ?? 0) > 0)')
    expect(evalSource).toContain('authoredDuration + continuityFrames')
    expect(evalSource).toContain('preferNativeVideo ? CompatiblePreviewVideo : CompatibleMediaPreviewVideo')
    expect(evalSource).toContain('props.requestInit ? src : getPreviewMediaProxySource(src)')
    expect(evalSource).toContain('const canHoldLastFrame = containsVideo && Number.isFinite(authoredDuration)')
    expect(evalSource).toContain('React.createElement(Remotion.Freeze')
    expect(evalSource).toContain('active: isContinuingPastCut')
    expect(evalSource).toContain('Math.max(2, Math.round(fps / 10))')
    expect(evalSource).toContain('getPreviewPremountFrames({')
    expect(evalSource).toContain('iosWebKit: isIOSWebKit()')
    expect(evalSource).toContain('premountFor,')
    expect(evalSource).toContain('(rangeEnd - rangeStart) / playbackRate')
    expect(evalSource).toContain('Math.min(authoredDuration, mediaDuration ?? authoredDuration)')
    expect(evalSource).toContain("crossOrigin: crossOrigin ?? 'anonymous'")
    expect(evalSource).toContain('pauseWhenBuffering: !safari')
    expect(evalSource).toContain('const { delayPlayback } = Remotion.useBufferState()')
    expect(evalSource).toContain('safariBufferHandleRef.current = delayPlayback()')
    expect(evalSource).toContain('safariBufferMutedStateRef.current = video.muted')
    expect(evalSource).toContain('void video.play().catch(() => undefined)')
    expect(evalSource).toContain('markReadyRef.current(video)')
    expect(evalSource).toContain('const primeTrimStart = () => {')
    expect(evalSource).toContain('video.currentTime = targetTime')
    expect(evalSource).toContain('Seek hidden')
    expect(evalSource).toContain('const readinessPoll = window.setInterval')
    expect(evalSource).toContain('window.clearInterval(readinessPoll)')
    expect(evalSource).toContain('isPreviewMediaVisuallyActive(video)')
    expect(evalSource).toContain("element.classList.contains('makaron-preview-readiness-gate')")
    expect(evalSource).toContain("element.dataset.makaronPreviewCacheSource !== 'true'")
    expect(evalSource).toContain('never block while the Player is still')
    expect(evalSource).toContain('if (!reportedReady.current)')
    expect(evalSource).toContain('event.currentTarget.currentTime = targetTime')
    expect(evalSource).toContain('(!event.currentTarget.paused || safariBufferHandleRef.current)')
    expect(evalSource).toContain('readiness?.isActiveMediaScene ?? frame >= 0')
    expect(evalSource).toContain('(parentReadiness?.isActiveMediaScene ?? true) && isWithinAuthoredRange')
    expect(evalSource).toContain("preload: preload ?? 'auto'")
    expect(evalSource).toContain("parsed.hostname === 'cdn.makaron.app'")
    expect(evalSource).toContain("parsed.hostname.endsWith('.supabase.co')")
    expect(evalSource).toContain('src: previewSrc')
    expect(evalSource).toContain('onWaiting: handleWaiting')
    expect(evalSource).toContain('onCanPlay: handleCanPlay')
    expect(evalSource).toContain('video.readyState < HTMLMediaElement.HAVE_FUTURE_DATA')
    expect(evalSource).toContain('Keep the timeline on the last valid frame')
    expect(evalSource).toContain("React.createElement('canvas'")
    expect(evalSource).toContain('video.requestVideoFrameCallback(captureNextFrame)')
    expect(evalSource).toContain('video.requestVideoFrameCallback(checkReadinessFrame)')
    expect(evalSource).toContain('Math.max(1, Math.round(fps / 15))')
    expect(evalSource).toContain('Math.max(2, Math.round(fps * 0.3))')
    expect(evalSource).toContain('lastRealMediaFrameBoundary - showLeadFrames')
    expect(evalSource).toContain('showLastFrameAt - captureLeadFrames')
    expect(evalSource).toContain('previewCacheStyle(style, cacheBox, showCachedFrame)')
    expect(evalSource).toContain('const showCachedFrame = Boolean(readiness?.showLastFrame && hasCachedFrame && cacheBox)')
    expect(evalSource).not.toContain('if (readiness.showLastFrame) return')
    expect(evalSource).toContain('PremountedPostmountedSequence forces its active wrapper opacity back to 1')
    expect(evalSource).toContain('Remotion.AbsoluteFill')
    expect(evalSource).toContain('opacity: mediaReady ? 1 : 0')
    expect(evalSource).toContain("props.layout === 'none' ? 'div' : Remotion.AbsoluteFill")
    expect(evalSource).toContain("display: 'contents'")
    expect(evalSource).toContain('style: showCachedFrame ? { ...style, opacity: 0 } : style')
    expect(evalSource).toContain('context.clearRect(0, 0, width, height)')
    expect(evalSource).toContain('postmountFor: canHoldLastFrame ? 0 : props.postmountFor')
    expect(rendererSource).not.toContain('EditableSceneBoundary')
    expect(rendererSource).toContain('const videoResolved = design.code')
    expect(rendererSource).not.toContain('function resolvePreviewVideoUrls')
    expect(rendererSource).toContain('resolveDesignImageUrls(design, videoResolved)')
    expect(rendererSource).not.toContain('frameRange: durationInFrames')
    expect(rendererSource).not.toContain('Skip first/last 3 frames')
    expect(uploadSource).toContain('evalRemotionJSX(code)')
  })

  it('lets a GUI trim override the authored initial video trim', () => {
    const evalSource = read('src/lib/evalRemotionJSX.ts')
    const runtimeSource = read('src/lib/editor/editable-react-runtime.ts')
    const dynamicDesignSource = read('src/remotion/DynamicDesign.tsx')

    expect(runtimeSource).toContain(
      "trim.trimBefore !== undefined ? { trimBefore: trim.trimBefore } : {}",
    )
    expect(runtimeSource).toContain(
      "trim.trimAfter !== undefined ? { trimAfter: trim.trimAfter } : {}",
    )
    expect(runtimeSource).not.toContain('currentProps.trimBefore === undefined')
    expect(runtimeSource).not.toContain('currentProps.trimAfter === undefined')
    expect(evalSource).toContain('createEditableReactRuntime(React, videoComponent, [CompatibleHtml5Video])')
    expect(dynamicDesignSource).toContain('createEditableReactRuntime(')
  })

  it('uses the real off-thread decoder for deterministic server previews', () => {
    const sandboxSource = read('src/remotion/DynamicDesign.tsx')
    const serverSource = read('src/lib/remotion-server.ts')
    const localRendererSource = read('src/lib/remotion-local-renderer.ts')

    expect(sandboxSource).toContain('OffthreadVideo: serverRendering ? serverVideo : withVideoFit(MediaVideo, true)')
    expect(serverSource).toContain('useOffthreadVideo: true')
    expect(serverSource).toContain("readEnv('REMOTION_RENDERER') === 'local'")
    expect(serverSource).toContain('renderDesignFrameLocal')
    expect(localRendererSource).toContain('export async function renderDesignFrameLocal')
    expect(localRendererSource).toContain('await renderStill({')
    expect(sandboxSource).toContain("from '../lib/remotion-code-normalization'")
    expect(sandboxSource).not.toContain("from '@/lib/remotion-code-normalization'")
    expect(localRendererSource).toContain("process.env.TMPDIR || '/tmp'")
    expect(localRendererSource).not.toContain("path.join(process.cwd(), '.remotion-bundle-local')")
  })

  it('does not auto-play Remotion compositions when code generation publishes a draft', () => {
    const source = read('src/components/ImageCanvas.tsx')

    expect(source).toContain('start from an explicit user click')
    expect(source).not.toContain('remotionAutoPlayRef')
    expect(source).not.toContain('Mark for auto-play')
    expect(source).toContain('pendingRemotionPlayRef.current = true')
    expect(source).toContain('if (ref && pendingRemotionPlayRef.current)')
    expect(source).toContain('start as soon as that ref is')
  })

  it('lets Remotion own buffering without explicitly pausing the player', () => {
    const source = read('src/components/ImageCanvas.tsx')
    const waitingStart = source.indexOf('const onWaiting = () => {')
    const resumeStart = source.indexOf('const onResume = () => {', waitingStart)
    const waitingHandler = source.slice(waitingStart, resumeStart)

    expect(waitingStart).toBeGreaterThan(-1)
    expect(waitingHandler).toContain('setRemotionBuffering(true)')
    expect(waitingHandler).not.toContain('player.pause()')
    expect(source).toContain("player.addEventListener('resume', onResume)")
    expect(source).not.toContain('if (!player || hasVideoElement) return')
    expect(source).toContain('onClick={(e) => { e.stopPropagation(); toggleRemotionPlay(); }}')
    expect(source).not.toContain('if (!remotionBuffering && !remotionLoading) toggleRemotionPlay()')
  })

  it('updates interactive input props without recompiling the composition', () => {
    const rendererSource = read('src/components/RemotionRenderer.tsx')

    expect(rendererSource).toContain('const designPropsRef = useRef(design.props || {})')
    expect(rendererSource).toContain('designPropsRef.current = design.props || {}')
    expect(rendererSource).toContain('}, [design.code, design.fontSubstitutions, retryToken, notifyLoading, fontBarrier, fontRenderKey, rasterLayers, editableSvg])')
    expect(rendererSource).toContain('}, [design.props, snapshotId, notifyLoading, fontRenderKey, fontBarrier, previewSources])')
    expect(rendererSource).not.toContain('}, [design.code, design.fontSubstitutions, design.props])')
  })

  it('degrades only browser preview fonts when a resource load fails', () => {
    const rendererSource = read('src/components/RemotionRenderer.tsx')

    expect(rendererSource).toContain('compileBrowserDesignWithDeferredPinnedFonts')
    expect(rendererSource).toContain('prepareRemotionFontCodeFromBundledCatalog')
    expect(rendererSource).toContain('const INTERACTIVE_FONT_WAIT_MS = 500')
    expect(rendererSource).toContain('Promise.race([')
    expect(rendererSource).toContain('A slow font manifest must not make the preview play button inert')
    expect(rendererSource).toContain('The Player and media nodes stay mounted')
    expect(rendererSource).not.toContain('void fontCompile.then(result => {\n              if (result.component) setComponent')
    expect(rendererSource).toContain('const INTERACTIVE_FONT_DEADLINE_MS = 4_000')
    expect(rendererSource).toContain('editableSvg ? EDITABLE_SVG_FONT_DEADLINE_MS : INTERACTIVE_FONT_WAIT_MS')
    expect(rendererSource).toMatch(/if \(editableSvg && !fontResult\?\.component\) throw[\s\S]+?comp = await compileBrowserDesignWithDeferredPinnedFonts/)
    expect(rendererSource).toContain('if (!fontRenderKey) fontWaitTimeout = setTimeout(finishFontWait')
    expect(rendererSource).toContain('if (fontsSettled) { compileLoadingRef.current = false; fontBarrier.release(); notifyLoading(); }')
    expect(rendererSource).toContain('void fontCompile.then(result => {\n              if (cancelled) return;')
    expect(rendererSource).toContain('isRecoverableRemotionPreviewError')
    expect(rendererSource).toContain("reportPreviewFailureRef.current('font-load'")
    expect(rendererSource).toContain('recovered: true')
    expect(rendererSource).not.toContain('Render error: {error.message}')
  })

  it('normalizes common agent Remotion scope declarations before evaluating code', () => {
    const evalSource = read('src/lib/evalRemotionJSX.ts')
    const sandboxSource = read('src/remotion/DynamicDesign.tsx')
    const normalizationSource = read('src/lib/remotion-code-normalization.ts')

    expect(evalSource).toContain('(?:window\\.)?Remotion')
    expect(evalSource).toContain('window\\.Remotion\\.')
    expect(evalSource).toContain('Remotion\\.')

    expect(sandboxSource).toContain('normalizeRemotionScopeDeclarations')
    expect(normalizationSource).toContain('(?:window\\.)?Remotion')
    expect(normalizationSource).toContain('window\\.Remotion\\.')
    expect(normalizationSource).toContain('Remotion\\.')
  })

  it('prefers the primary composition instead of the first helper function', () => {
    const evalSource = read('src/lib/evalRemotionJSX.ts')
    const sandboxSource = read('src/remotion/DynamicDesign.tsx')
    const serverSource = read('src/lib/remotion-server.ts')

    expect(evalSource).toContain("const preferred = ['Composition', 'Design', 'AgentDesign', 'DevLog', 'App', 'Main', 'Scene']")
    expect(evalSource).toContain("return names[names.length - 1] || 'Design'")

    expect(sandboxSource).toContain("const preferred = ['Composition', 'Design', 'AgentDesign', 'DevLog', 'App', 'Main', 'Scene']")
    expect(sandboxSource).toContain("return names[names.length - 1] || 'Design'")

    expect(serverSource).toContain('prepareRemotionCodeForSandbox(design.code)')
    expect(serverSource).toContain('designProps: normalizeRemotionTextValue(design.props || {})')
    expect(serverSource).not.toContain('remoteImageToDataUrl')
    expect(serverSource).not.toContain('resolveRemoteImagesForSandbox')
  })

  it('wraps helper-first code for the existing sandbox snapshot evaluator', () => {
    const prepared = prepareRemotionCodeForSandbox(`
      const { AbsoluteFill, Video } = window.Remotion;
      function Caption(props) {
        return <div>{props.text}</div>;
      }
      function DevLogComposition(props) {
        return <AbsoluteFill><Caption text={props.title} /></AbsoluteFill>;
      }
    `)

    expect(prepared).toMatch(/^function Design\(props\)/)
    expect(prepared).toContain('React.createElement(DevLogComposition, props)')
    expect(prepared).not.toContain('window.Remotion')
    expect(prepared).not.toContain('const { AbsoluteFill, Video }')
  })
})
