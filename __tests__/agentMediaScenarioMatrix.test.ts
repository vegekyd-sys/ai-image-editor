import { formatImageCapabilitiesForAgent } from '@/lib/image-model-capabilities'
import { describe, expect, it } from 'vitest'
import { validateVideoScript } from '@/lib/video-harness'
import { readAgentContractSource, readAgentAwareSource } from './helpers/agentRuntimeSource'

const root = process.cwd()
const read = (relativePath: string) => readAgentContractSource(root, relativePath)

describe('agent media scenario matrix', () => {
  const agent = read('src/lib/prompts/agent.md')
  const image = read('src/lib/prompts/image.md')
  const cutout = read('src/lib/prompts/cutout.md')
  const generateImageTool = read('src/lib/prompts/generate_image_tool.md')
  const imageCapabilities = formatImageCapabilitiesForAgent()
  const stickerMaker = read('src/skills/sticker-maker/SKILL.md')
  const animate = read('src/lib/prompts/animate.md')
  const audio = read('src/lib/prompts/audio.md')
  const coding = read('src/lib/prompts/agent-coding.md')
  const remotion = read('src/lib/prompts/remotion-composition.md')
  const remotionDirectorContract = read('src/skills/_shared/remotion-director-contract.md')
  const ffmpegSkill = read('src/skills/video-ffmpeg-lab/SKILL.md')
  const agentTs = read('src/lib/agent.ts')
  const agentContext = read('src/lib/agent-context.ts')
  const editor = read('src/components/Editor.tsx')
  const agentDualWriter = read('src/lib/agentDualWriter.ts')
  const useProject = read('src/hooks/useProject.ts')
  const projectEntry = read('src/lib/editor/project-entry.server.ts')
  const agentRoute = read('src/app/api/agent/route.ts')
  const designHarness = read('src/lib/design-harness.ts')
  const mediaAspect = read('src/lib/media-aspect.ts')
  const compositionDuration = read('src/lib/composition-duration.ts')
  const animateRoute = read('src/app/api/animate/route.ts')
  const videoSnapshotRoute = read('src/app/api/video-snapshot/route.ts')
  const createVideo = read('src/lib/skills/create-video.ts')
  const mcpServer = read('src/mcp/server.ts')
  const cli = read('packages/makaron-cli/bin/makaron.mjs')

  it('keeps the core agent prompt as a lightweight router', () => {
    // Local editing adds explicit inspected source/range, ASR and edit-intent rules.
    const core = readAgentAwareSource(root, 'src/lib/prompts/agent.md')
    const localEditPolicy = core.split('## Router\n\n')[1].split('Use the smallest capable workflow.')[0]
    expect(localEditPolicy.length).toBeLessThan(6_000)
    expect(core.replace(localEditPolicy, '').length).toBeLessThan(8_000)
    expect(core.length).toBeLessThan(14_000)
    expect(agent).toContain("read_file('prompts/image.md')")
    expect(agent).toContain("read_file('prompts/animate.md')")
    expect(agent).toContain('`skills/video-ffmpeg-lab/SKILL.md`')
    expect(agent).toContain('Default tool: `generate_image`')
    expect(agent).toContain('New video generation uses `generate_animation`')
    expect(agent).toContain('Substantial scripts: `write_code_file` -> `run_code(code_path)`')
    expect(agent).toContain('Substantial code uses `write_code_file` -> `run_code(code_path)`')
    expect(agent).toContain('transcript requests or speech-dependent edits')
    expect(agent).toContain('transcription only when exact timing matters')
    expect(agent).toContain('prompts/remotion-composition.md')
    expect(agent).toContain('skills/_shared/remotion-director-contract.md')
    expect(agent).toContain("read_file('prompts/audio.md')")
    expect(audio).toContain('2026-07-20')
    expect(audio).toContain('20+ languages')
    expect(audio).toContain('reference_voices')
    expect(agentTs).toContain('helper components must receive values through their own parameters')
  })

  it('applies the Remotion director contract to all composition work', () => {
    expect(remotion).toContain('Director Contract')
    expect(remotion).toContain('Every editable Remotion composition must be planned as a video')
    expect(remotion).toContain('skills/_shared/remotion-director-contract.md')
    expect(remotion).toContain('Director layer: purpose, audience, core message')
    expect(remotion).toContain('Composition layer: `function Composition(props)`')
    expect(coding).toContain('skills/_shared/remotion-director-contract.md')
    expect(remotionDirectorContract).toContain('Director Layer vs Composition Layer')
    expect(remotionDirectorContract).toContain('The director layer decides what the viewer experiences over time')
    expect(remotionDirectorContract).toContain('The Remotion composition layer implements that direction')
    expect(remotionDirectorContract).toContain('Editable ownership instrumentation is runtime-owned')
    expect(remotionDirectorContract).not.toContain('editable `props`, `data-editable`, and `editables`')
    expect(remotionDirectorContract).toContain('Do not let the implementation layer invent the creative structure by accident')
    expect(remotionDirectorContract).toContain('Do not default to hero sections, card grids')
    expect(remotionDirectorContract).toContain('The final plan must map cleanly to `<Sequence>` ranges')
    expect(remotionDirectorContract).toContain('skills/_shared/studio-production/taste-direction.md')
    expect(remotionDirectorContract).toContain('libraries, not universal rules')
  })

  it('preserves old image scenarios in the dedicated image guide', () => {
    const required = [
      'Snapshot Index',
      'reference_media_indices',
      'Restore From Original Snapshot',
      'Red Annotations',
      "skill='enhance'",
      "skill='creative'",
      "skill='wild'",
      "skill='captions'",
      "Image Model Capability",
      'Context Mode',
      'Keep every person',
      'Do NOT add any text, watermarks, or borders',
      'Reference Image Uploaded by User',
    ]

    for (const marker of required) {
      expect(image).toContain(marker)
    }
  })

  it('keeps generate_image tool description short while pointing to the full image guide', () => {
    expect(generateImageTool.length).toBeLessThan(2_500)
    expect(generateImageTool).toContain("read_file('prompts/image.md')")
    expect(generateImageTool).toContain('media_index')
    expect(generateImageTool).toContain('reference_media_indices')
    expect(generateImageTool).toContain('`inspect_element` → `edit_element`')
    expect(imageCapabilities).toContain('Context Mode (promptMode=context)')
    expect(imageCapabilities).toContain('pass the user request verbatim')
    expect(imageCapabilities).toContain('set isNsfw=true')
  })

  it('routes natural-language transparency and cutouts through the explicit tool contract', () => {
    expect(generateImageTool).toContain('去背景/抠图/抠像')
    expect(generateImageTool).toContain('background: "transparent"')
    expect(generateImageTool).toContain('pass its `media_index`')
    expect(generateImageTool).toContain('omit `media_index` for transparent text-to-image')
    expect(generateImageTool).toContain('six stickers on 16:9')
    expect(generateImageTool).toContain('the requested layout wins')
    expect(image).toContain('Interpret the user\'s meaning, not a hard-coded keyword list')
    expect(image).toContain('This is an image-to-image cutout/edit')
    expect(imageCapabilities).toContain('Prefer retaining reference content, then requested ratio, transparency and resolution')
    expect(image).toContain('Never claim an opaque image or synthetic checkerboard has real alpha')
    expect(image).toContain("read_file('prompts/cutout.md')")
    expect(generateImageTool).toContain('read `prompts/cutout.md` once')
    expect(generateImageTool).toContain('do not append ordinary composition/scene-layout preservation')
    expect(cutout).toContain('Pixel-faithful foreground extraction, not a redesign or regeneration.')
    expect(cutout).toContain('Keep only ...')
    expect(cutout).toContain('Return a real transparent PNG with clean natural edges')
    expect(cutout).toContain('Do not invent hidden body areas')
    expect(cutout).toContain('Semi-transparent UI or effects')
    expect(cutout).toContain('Architecture')
    expect(stickerMaker).toContain('`prompts/cutout.md`')
    expect(stickerMaker).toContain('does not replace the general cutout contract')
  })

  it('prevents Remotion helper components from reading outer props', () => {
    expect(remotion).toContain('Only `Composition(props)` may read `props` directly')
    expect(remotion).toContain('Helper components must receive every value they use as function parameters')
    expect(remotion).toContain('never reference outer `props`')
  })

  it('keeps video generation default on Kling 4.0 Flash while separating standard SeeDance', () => {
    expect(agent).toContain('Default video model is Kling 4.0 Flash')
    expect(animate).toContain("Default model behavior: respect the user/app model selection first, then the active Skill's workflow-specific default")
    expect(animate).toContain('Otherwise use Kling 4.0 Flash')
    expect(animate).toContain('Treat `seedance-fast` and standard `seedance` as separate models')
    expect(ffmpegSkill).toContain('| SeeDance | 15s | 15.5s | <=50MB; width/height 300-6000px')
    expect(ffmpegSkill).toContain('Default video model, higher quality')
    expect(ffmpegSkill).toContain('| Kling 4.0 | 30s | 30s total, >=3s each | <=200MB each; 720-2160px per side')
    expect(ffmpegSkill).toContain('Native generation or typed edit; edit preserves source audio')
    expect(ffmpegSkill).toContain('call `transcribe_audio` before `run_code`')
    expect(ffmpegSkill).not.toContain('Cheaper/default')
  })

  it('keeps native default text-to-video reachable without generating an intermediate image', () => {
    expect(agent).toContain('Kling 4.0 Flash supports native text-to-video')
    expect(agent).toContain('Do not generate an intermediate image first')
    expect(animate).toContain('Zero images can use native SeeDance or Wan 3.0 text-to-video')
    expect(animate).toContain('do not call `generate_image` first')
    expect(agentTs).toContain('!supportsNativeTextToVideo(videoModel)')
    expect(animateRoute).toContain('!supportsNativeTextToVideo(selectedVideoModel)')
    expect(videoSnapshotRoute).toContain('!supportsNativeTextToVideo(selectedVideoModel)')
    expect(mcpServer).toContain("default([]).describe('Optional public image URLs")
    expect(cli).toContain('const supportsNativeTextToVideo =')
    expect(cli).toContain('const isSeedanceModel =')
    expect(cli).toContain('!images.length && !videos.length && !audios.length && !referenceVoices.length && !supportsNativeTextToVideo')
  })

  it('validates model image limits only after Media Index selection', () => {
    expect(agentTs).not.toContain('imageReferenceCount: imageUrls.filter(Boolean)')

    const entryPreflightStart = createVideo.indexOf('const modelError = validateVideoModelRequest({')
    const filteredPreflightStart = createVideo.indexOf('const filteredModelError = validateVideoModelRequest({')
    expect(entryPreflightStart).toBeGreaterThanOrEqual(0)
    expect(filteredPreflightStart).toBeGreaterThan(entryPreflightStart)
    expect(createVideo.slice(entryPreflightStart, filteredPreflightStart)).not.toContain('imageReferenceCount:')
    expect(createVideo.slice(filteredPreflightStart)).toContain('imageReferenceCount: filteredImages.length')
  })

  it('separates generic coding, Remotion composition, and node media outputs', () => {
    expect(coding).toContain('Generic Coding (run_code)')
    expect(coding).toContain('runtime: "composition"')
    expect(coding).toContain('legacy alias for `runtime: "composition"`')
    expect(coding).toContain('Node Media Runtime')
    expect(coding).toContain('For direct user-facing MP4 requests such as "split this video into two videos"')
    expect(coding).toContain('immediately publish the exported MP4s with `write_file({ fromWorkspaceOutputs: true, mediaType: "video", limit: N })`')
    expect(coding).toContain('Intermediate chunks for long-video model-preparation workflows stay as workspace outputs')
    expect(coding).toContain('pass those 1-based indices in the `run_code` tool input as `media_refs`')
    expect(coding).toContain('Two 9:16 videos spliced together must return a 9:16 canvas')
    expect(coding).toContain('Ordinary splice of two existing timeline videos: `runtime: "composition"`, not node.')
    expect(coding).toContain('Do not use node/FFmpeg for ordinary editable timeline splicing of two existing videos')
    expect(coding).toContain('Do not switch from composition to node/FFmpeg as a fallback for ordinary timeline splicing')
    expect(coding).toContain('Failed or imperfect Remotion preview for ordinary splice: patch composition, not node fallback.')
    expect(coding).toContain('[Current Composition]')
    expect(coding).toContain('[Current composition pointer]')
    expect(coding).toContain('code_path')
    expect(coding).not.toContain('[Current design code]')
    expect(coding).not.toContain('[Current Remotion composition code]')
    expect(coding).not.toContain('### Video Designs')
    expect(coding).not.toContain('花字')
    expect(coding).not.toContain('Think like a music video director')
    expect(remotion).toContain('Remotion Composition')
    expect(remotion).toContain('Canvas Aspect Contract')
    expect(remotion).toContain("The user's explicit output aspect owns the Remotion canvas")
    expect(remotion).toContain('target_aspect_ratio: "9:16"')
    expect(remotion).toContain('Only when no output aspect or reframe is requested, derive the canvas from the selected Media Index video dimensions')
    expect(remotion).toContain('Never place 9:16 timeline videos into a 16:9 canvas')
    expect(remotion).toContain('width: 1080')
    expect(remotion).toContain('height: 1920')
    expect(coding).toContain('Editable Boundary')
    expect(coding).toContain('For the full props-first text/image/video/trim rules, read `prompts/remotion-composition.md`')
    expect(coding).not.toContain('Put `data-editable="fieldId"` on the visible measurable wrapper')
    expect(coding).not.toContain('Video trim editables must declare `trimBeforePropKey`')
    expect(remotion).toContain('Editable Composition Contract')
    expect(remotion).toContain('discovers visible text/media sinks, infers the Editable Manifest')
    expect(remotion).toContain('Do not write an `editables` array or editor-specific')
    expect(remotion).toContain('Ordinary JSX literals, local const strings, static scene arrays')
    expect(remotion).toContain('primary media URLs')
    expect(remotion).toContain('Ordinary reusable React components work without editor-specific parameters')
    expect(remotion).toContain('do not add `id`, `editableId`, marker')
    expect(remotion).toContain('data-editable-ignore')
    expect(remotion).toContain('add one explicit')
    expect(remotion).toContain('Legacy explicit `editables` metadata remains')
    expect(remotion).toContain('when patching')
    expect(remotion).toContain('Video trim is non-destructive and belongs to the selected video node')
    expect(remotion).toContain('Omit `editables`')
    expect(remotion).toContain('trimBefore')
    expect(remotion).toContain('<Sequence>')
    expect(remotion).toContain('put two existing timeline videos together')
    expect(remotion).toContain('Do not fall back to FFmpeg/node for ordinary timeline splicing')
    expect(remotion).toContain('put the literal 1-based `<<<media_N>>>` marker in props or code')
    expect(remotion).toContain('Never manually translate Media Index N to `ctx.snapshotImages[N]`')
    expect(remotion).toContain('composition draft')
    expect(remotion).toContain('Visual verification is required for transitions, subtitles')
    expect(remotion).toContain('If `preview_frame` returns an image or no explicit textual error')
    expect(remotion).toContain('do not rewrite the composition again or stop a requested MP4 delivery')
    expect(remotion).toContain('Do not tell the user a clip is 18s while returning a 20s animation')
    expect(remotion).toContain('Never leave `durationInSeconds: 1` on a multi-scene timeline')
    expect(remotion).toContain('function Composition(props)')
    expect(remotion).not.toContain('function Design(props)')
    expect(coding).not.toContain('ALL`run_code` output')
    expect(coding).not.toContain('ALL** `run_code` output')
    expect(agentTs).toContain('\\`type: "files"\\` outputs are already saved workspace files')
    expect(agentTs).toContain("z.enum(['composition', 'design', 'node'])")
    expect(agentTs).toContain("type: 'render' | 'composition'")
    expect(agentTs).toContain("result.type.trim().toLowerCase()")
    expect(agentTs).toContain("resultKind === 'composition'")
    expect(agentTs).toContain("\\`{ type: 'composition', code, width, height, props?, animation?, fontSubstitutions? }\\`")
    expect(agentTs).toContain('Refusing to save raw Remotion source as JSON')
    expect(agentTs).toContain("type: z.enum(['text', 'image', 'video'])")
    expect(agentTs).toContain('validateDesign(design)')
    expect(agentTs).toContain('normalizedComposition.editables')
    expect(agentTs).toContain('editables: previous?.editables')
    expect(agentTs).toContain('validateCompositionMediaAspect')
    expect(agentTs).toContain('Composition rejected: selected timeline video(s)')
    expect(agentTs).toContain('9:16 sources must return a 9:16 canvas')
    expect(agentTs).toContain('not individual binary outputs from type:"files"')
    expect(agentTs).toContain('Never use node as a fallback for ordinary editable timeline splicing')
    expect(agentTs).toContain('mediaResult.type === \'video\'')
    expect(agentTs).toContain('transcribe_audio')
    expect(agentTs).toContain('transcribeWithVolcengineAsr')
    expect(agentTs).toContain('createOptionalNarrationCueArtifact')
    expect(agentTs).toContain('The ASR transcript above succeeded and remains usable. Do not retranscribe')
    expect(agentTs).not.toContain('return { error: `Narration alignment failed:')
  })

  it('keeps agent-visible media context on composition terminology', () => {
    expect(agentContext).toContain("isComposition ? 'composition' : 'image'")
    expect(agentContext).toContain('[composition code: ')
    expect(agentContext).toContain('[COMPOSITION MODE]')
    expect(agentContext).toContain('[Current Composition]')
    expect(agentContext).toContain('[Composition Editable State]')
    expect(agentContext).toContain('runtime: "composition"')
    expect(agentContext).toContain('code_path')
    expect(agentContext).toContain('normalizeLegacyCompositionDescription')
    expect(agentContext).toContain('formatVideoMediaSpec(videoMeta)')
    expect(agentContext).toContain('formatTranscriptMediaHint(videoMeta)')
    expect(agentContext).toContain('[ASR transcript cached:')
    expect(agentContext).toContain('videoSpec ? `video, ${videoSpec}`')
    expect(agentContext).toContain("return s.type === 'video' && videoUrl ? videoUrl : (s.image_url || '')")
    expect(agentDualWriter).toContain("case 'preview_frame_captured'")
    expect(agentDualWriter).toContain('messageId: this.currentMessageId')
    expect(projectEntry).toContain(".in('type', ['preview_frame_captured', 'source', 'tool_call', 'image'])")
    expect(useProject).toContain('previewImagesByMessage')
    expect(agentContext).toContain("normalizeLegacyCompositionDescription(s.description, '[Remotion composition]')")
    expect(agentContext).not.toContain('[code: ')
    expect(agentContext).not.toContain('[DESIGN MODE]')
    expect(agentContext).not.toContain('[Current Design]')
    expect(agentContext).not.toContain('[Design Editable State]')

    expect(agentTs).toContain('[Current composition pointer]')
    expect(agentTs).toContain('currentDesignPath')
    expect(agentTs).toContain('code_path')
    expect(agentTs).toContain('Capture one visual frame or a 2-6 frame contact sheet')
    expect(agentTs).toContain('frames: z.array(z.number()).min(2).max(6)')
    expect(agentTs).toContain('createContactSheet')
    expect(agentTs).toContain('composition: z.object({')
    expect(agentTs).toContain('resolvedComposition && !resolvedComposition.code && executableCode.trim()')
    expect(agentTs).toContain("result = { type: 'render', ...resolvedComposition }")
    expect(agentTs).toContain('Provide executable code, a code_path, a direct composition payload, or durable composition parts.')
    expect(agentTs).toContain('raw uploaded/generated videos are extracted with FFmpeg')
    expect(agentTs).toContain('Patch failed: no base composition')
    expect(agentTs).toContain('Composition ready')
    expect(agentTs).toContain('autosaved to')
    expect(agentTs).toContain('code_path: autosave.path')
    expect(agentTs).not.toContain('Draft is not saved yet')
    expect(agentTs).toContain('persistCompositionDraft')
    expect(agentTs).toContain('call preview_frame before telling the user it is complete')
    expect(agentTs).toContain('animation.durationInSeconds matches the final frame count')
    expect(agentTs).toContain('normalizeCompositionAnimation')
    expect(compositionDuration).toContain('inferCompositionTotalFrames')
    expect(agentTs).toContain('resolveMediaMarkersInValue')
    expect(designHarness).toContain('a Media Index marker could not be resolved')
    expect(agentTs).not.toContain('[Current Remotion composition code')
    expect(agentTs).not.toContain('[Current design code')
    expect(agentTs).not.toContain('Capture a screenshot of a design')
    expect(agentTs).not.toContain('No design found')
    expect(agentTs).not.toContain('Design ready')

    expect(editor).toContain("isComposition ? 'composition' : 'image'")
    expect(editor).toContain("normalizeLegacyCompositionDescription(s.description, '[composition]')")
    expect(editor).toContain('formatVideoMediaSpec(s.videoMeta)')
    expect(editor).toContain('current Remotion composition via run_code patch')
    expect(agentDualWriter).toContain('description: designDesc,')
    expect(read('src/lib/publish-design.ts')).toContain("description: input.description || '[composition]'")
    expect(editor).not.toContain("description: designDesc || '[design]'")
    expect(agentDualWriter).not.toContain("description: designDesc || '[design]'")
    expect(editor).not.toContain('current design via run_code patch')

    expect(agentRoute).toContain('latest Remotion composition code')
    expect(agentRoute).not.toContain('latest design code')

    expect(mediaAspect).toContain('formatAspectRatio')
    expect(mediaAspect).toContain('formatVideoMediaSpec')
  })

  it('keeps generic image/layout routing away from Remotion design terminology', () => {
    expect(agent).toContain('layout/mockup image generation')
    expect(agent).toContain('generic layout/mockup/image tasks')
    expect(read('src/lib/image-model-capabilities.ts')).toContain('product, text, layout, face restoration and director storyboards')
    expect(imageCapabilities).toContain('multi-turn layout/mockup image tasks')
    expect(image).toContain('images, videos, Remotion compositions, and node media work')
    expect(coding).toContain('generic layout/mockup/image tasks')
    expect(agent).not.toContain('design/layout generation')
    expect(generateImageTool).not.toContain('design/layout images')
    expect(generateImageTool).not.toContain('multi-turn design tasks')

    expect(designHarness).toContain('Composition rejected')
    expect(designHarness).toContain('Composition compile error')
    expect(designHarness).not.toContain('Design rejected')
    expect(designHarness).not.toContain('Design compile error')
  })

  it('documents the new long-video FFmpeg state machine', () => {
    const required = [
      'Long-video state machine',
      'probe_source',
      'split_source',
      'generate_chunks',
      'collect_outputs',
      'assemble_outputs',
      'publish_final',
      'Do not run the same split again',
      'Never publish source chunks for model-preparation workflows as timeline snapshots',
      'Direct user-facing split/trim/export requests are different: publish those MP4 deliverables to the timeline',
      'Do not start a second `run_code` just to re-open a file from the previous temp directory',
      'export both from the first `type: "files"` run and publish both to the timeline with `fromWorkspaceOutputs`',
      'the `run_code` tool call must include those 1-based indices as `media_refs`',
      'use Remotion composition instead',
      'do not spend a separate `run_code` call only to probe before a simple split',
      'inputFiles[0].duration',
      'explicit user-stated cut points',
      'if (inputFiles.length < 2)',
    ]

    for (const marker of required) {
      expect(ffmpegSkill).toContain(marker)
    }
  })
})

describe('video script harness old and new scenarios', () => {
  it('old photo-to-video scenario requires media markers', () => {
    expect(validateVideoScript({
      prompt: 'Make a dreamy slow zoom video.',
      imageCount: 2,
    })).toContain('MUST use <<<media_1>>>')
  })

  it('old multi-image video scenario rejects out-of-range markers', () => {
    expect(validateVideoScript({
      prompt: 'Shot 1: use <<<media_3>>>.',
      imageCount: 2,
    })).toContain('has no usable media')
  })

  it('ignores failed video placeholders for native text-to-video retries', () => {
    expect(validateVideoScript({
      prompt: 'Boudoir Editorial\nShot 1 (4s): Tasteful fashion film.\nStyle: Premium editorial lighting.',
      imageCount: 1,
      availableMediaIndices: [],
      imageUrls: ['/video-placeholder.png'],
      model: 'seedance-2.5',
      duration: 4,
    })).toBeNull()
  })

  it('does not allow a failed video placeholder to be referenced', () => {
    expect(validateVideoScript({
      prompt: 'Shot 1 (4s): Animate <<<media_1>>>.',
      imageCount: 1,
      availableMediaIndices: [],
      imageUrls: ['/video-placeholder.png'],
      model: 'seedance-2.5',
      duration: 4,
    })).toContain('has no usable media')
  })

  it('old external reference video scenario rejects URLs embedded in prompt text', () => {
    expect(validateVideoScript({
      prompt: 'Use https://example.com/source.mp4 as motion reference.',
      imageCount: 0,
    })).toContain('video_ref_url')
  })

  it('old workspace asset scenario rejects duplicate image_refs from Media Index', () => {
    expect(validateVideoScript({
      prompt: 'Animate <<<media_1>>>.',
      imageCount: 1,
      imageUrls: ['https://cdn.example.com/a.jpg'],
      imageRefs: ['https://cdn.example.com/a.jpg'],
    })).toContain('already <<<media_1>>>')
  })

  it('new SeeDance video edit scenario rejects base mode and asks for feature mode', () => {
    expect(validateVideoScript({
      prompt: 'Restyle <<<media_1>>>.',
      imageCount: 1,
      videoRefUrl: 'https://cdn.example.com/source.mp4',
      videoRefType: 'base',
      model: 'seedance',
    })).toContain('base mode')
  })

  it('retired Kling motion-control rejects video_ref_url before submission', () => {
    expect(validateVideoScript({
      prompt: 'Motion transfer',
      imageCount: 1,
      videoRefUrl: 'https://cdn.example.com/motion.mp4',
      motionControl: true,
      model: 'kling',
    })).toContain('retired')
  })

  it('new Grok video scenario supports one or more feature references', () => {
    expect(validateVideoScript({
      prompt: 'Shot 1 (1s): Animate <<<media_1>>> with a slow push-in.',
      imageCount: 1,
      model: 'grok',
      duration: 1,
    })).toBeNull()

    expect(validateVideoScript({
      prompt: 'Shot 1 (1s): Blend <<<media_1>>> and <<<media_2>>>.',
      imageCount: 2,
      model: 'grok',
      duration: 1,
    })).toBeNull()

    expect(validateVideoScript({
      prompt: 'Blend <<<media_1>>>, <<<media_2>>>, <<<media_3>>>, <<<media_4>>>, <<<media_5>>>, <<<media_6>>>, <<<media_7>>>, and <<<media_8>>>.',
      imageCount: 8,
      model: 'grok',
      duration: 1,
    })).toContain('supports at most 7 reference images')
  })
})
