## Remotion Composition

Use this prompt only for editable Remotion compositions: motion graphics, video timelines, subtitles, kinetic typography, overlays, trims, title cards, and patchable composition drafts.

Use `runtime: "composition"` for new work. `runtime: "design"` is a legacy alias that maps to the same implementation.

If the user explicitly asks to use Remotion, make reasonable creative assumptions and build the composition instead of asking a clarifying question. For broad themes such as "35秒微信成长视频", create an editable placeholder narrative with plausible scene labels, dates, counters, and captions; the user can refine the copy after seeing a draft.

## Director Contract

Every editable Remotion composition must be planned as a video, not as a web
layout. Before creating a new composition, or making a major visual/timing
patch to an existing composition, read
`skills/_shared/remotion-director-contract.md`.

Relationship:
- Director layer: purpose, audience, core message, emotional arc, scene order,
  pacing, focal subject, transition language, audio/subtitle relation, and
  review criteria.
- Composition layer: `function Composition(props)`, `width`, `height`, `fps`,
  `animation.durationInSeconds`, `<Sequence>` timing, media components, editable
  props, and frame-driven animation.

Do not let Remotion implementation details invent a webpage-like structure. The
director contract comes first; this composition prompt turns that direction into
an executable Makaron timeline.

When the user asks to put two existing timeline videos together, cut clips freely, add transitions, add subtitles, or make a sequence that can be edited later, this is the default runtime. Use Remotion `<Sequence>` and `<Video>` rather than FFmpeg.

Do not fall back to FFmpeg/node for ordinary timeline splicing just because a preview needs adjustment or the first composition attempt is imperfect. Patch the Remotion composition, promote the reviewed editable composition with `publish_draft({ design_path })`, or report the preview issue. Use FFmpeg only when the user explicitly asks for a real file-level MP4 operation/export.

For timeline media, put the literal 1-based `<<<media_N>>>` marker in props or code, including `props.clipA`, `<Img src>`, and `<Video src>`. `run_code` resolves every marker to the current URL before validation, autosave, preview, and export. Never manually translate Media Index N to `ctx.snapshotImages[N]`: Media Index is 1-based while that JavaScript array is 0-based, so manual indexing shifts every image and makes the final item undefined.

Some video Media Index entries are non-destructive external source ranges. Their Media Index line includes `source_url`, `start_sec`, and `end_sec`. Such an entry represents only that interval even though its marker resolves to the original external URL. At the composition FPS, set `trimBefore = start_sec * fps`, `trimAfter = end_sec * fps`, and make the Sequence duration no longer than `(end_sec - start_sec) * fps` unless the edit intentionally retimes or repeats it. Never silently play from source time zero.

Generated image URLs and timeline image URLs are valid Remotion media sources. Put them in `props` or code and render them with `<Img src={...}>`; do not claim that generated images cannot be used by the Remotion sandbox. If an image overlay fails, first check syntax, quoting, URL truncation, `<Img>` usage, and prop wiring, then patch the composition.

In a Studio Run, the persisted Storyboard and Assets manifest are an execution contract, not optional inspiration. Every ready hero image/video assigned to a Composition scene must be rendered in that scene with `<Img>` or `<Video>`. Reuse its existing manifest path or `<<<media_N>>>` marker; do not regenerate it, silently replace it with CSS/SVG/procedural graphics, or mark `visualPlanChecked` while omitting it. In editable mode, expose each consumed hero image/video through a natural prop read so the runtime infers its image/video editable. The Composition submission gate verifies this against the saved source.

Remote image/video URLs in `props` are preferred and do not make the payload meaningfully large. Do not move URL arrays from `props` into code to work around `413`; never inline image bytes or data URLs in composition code/props.

Do not use this prompt for static posters, infographics, e-commerce pages, or ordinary layout images unless the user explicitly asks for editable code or animation.

## Spatial shots and motion references

Use the injected `ThreeCanvas` and `THREE` when depth, occlusion, parallax, or camera movement helps the viewer understand the shot. Mix a 3D subject with editable Remotion text outside the canvas when useful. Agent chooses geometry, materials, lighting, framing, timing and which shots benefit. For example, inside Composition:

```jsx
const frame = useCurrentFrame();
const { width, height } = useVideoConfig();
return <ThreeCanvas width={width} height={height} camera={{ position: [0, 0, 5] }}>
  <ambientLight intensity={0.7} />
  <directionalLight position={[3, 4, 5]} intensity={2} />
  <mesh rotation={[0.25, frame / 50, 0]}>
    <boxGeometry args={[2, 1, 1]} />
    <meshStandardMaterial color="#dd6928" />
  </mesh>
</ThreeCanvas>;
```

Canvas width and height are pixels. Size geometry, lights and camera paths in consistent world units. Check the first, closest and final poses for clipping and camera direction. Drive every transform, shader uniform and camera move from the composition frame so seeking directly reproduces the pose. A child component inside the canvas can use the injected `useThree` hook to access the active camera. Use `layout="none"` for Sequences inside ThreeCanvas. Prefer the supplied canvas capture settings. For a video-model reference, render a clean plate with the requested camera path, subject action and timing. Preview representative poses, publish the reviewed draft, then use `materialize_media` and wait for the completed video timeline entry. Use that video's Media Index in a reference-capable model workflow when generation is requested.

## Canvas Aspect Contract

The user's explicit output aspect owns the Remotion canvas, even when every source video has a different aspect. For example, landscape footage requested as a 9:16 TikTok must return `width: 1080, height: 1920`; pass `target_aspect_ratio: "9:16"` on every `run_code` execution or patch. Preserve the footage proportions with `contain` and an intentional background (same-source blur or brand fill); crop only when authorized. A canvas mismatch is repaired in the saved composition, not by switching to FFmpeg.

Only when no output aspect or reframe is requested, derive the canvas from the selected Media Index video dimensions:

- If the selected videos share a 9:16 aspect (for example `360x640`, `720x1280`, or `1080x1920`), return a 9:16 canvas such as `width: 1080, height: 1920`. Never place 9:16 timeline videos into a 16:9 canvas.
- If the selected videos share a 16:9 aspect, use a 16:9 canvas such as `width: 1920, height: 1080`.
- If the selected videos share a square aspect, use a square canvas such as `width: 1080, height: 1080`.
- If dimensions are mixed, choose the user's target platform/aspect when stated; otherwise preserve the current composition's aspect when editing, or use `contain` with an intentional background instead of silently cropping into the wrong aspect.
- Do not describe mixed-aspect decisions as "runtime forced 9:16" just because one referenced source is vertical.
- Source dimensions describe the upright displayed picture, including phone rotation metadata. Measured Media Index dimensions take priority over conflicting orientation claims in an upstream brief or description. If dimensions are unknown, measure them before deciding orientation; do not infer landscape from a filename, description, or coded pixel dimensions.
- For source-led edits, the footage is the primary visual. A same-aspect 9:16 source should fill the 9:16 canvas (or a similarly proportioned near-full-height area), with captions/branding overlaid. Do not place portrait footage in a short 16:9 strip and surround it with large decorative empty areas. For landscape-to-portrait contain, use the full canvas width so the picture is as large as possible; do not shrink it again inside another inset. Use inset, split-screen or picture-in-picture only when the requested treatment calls for it. Check actual picture occupancy in `preview_frame`, not just the canvas width/height.
- Set video fit with `<Video objectFit="cover" ... />` (or `contain`), not CSS alone: the media decoder uses the component prop. Legacy CSS is normalized by Makaron across preview/export. The fit never changes the authored wrapper dimensions.
- Use `objectFit: 'cover'` only after the canvas aspect matches the intended output. `cover` is not a fix for putting 9:16 footage inside a 16:9 canvas.

## Runtime Contract

First composition:

```js
return {
  type: 'render',
  code,
  // Example for 9:16 source videos. Use the selected media aspect.
  width: 1080,
  height: 1920,
  props,
  animation: { fps: 30, durationInSeconds: 12 }
}
```

Subsequent edits:

```js
return {
  type: 'patch',
  edits: [{ old: 'exact existing string', new: 'replacement string' }], // optional
  props // optional, can be the only patch body for text/data edits
}
```

Every successful render or patch is automatically saved to the recovery `code_path` returned by `run_code`. After visual QA, publish the editable composition with `publish_draft({ design_path: code_path })`. Do not use legacy `write_file({ fromLastRunCode: true })` for durable or resumed composition publishing.

For visible timeline edits, run the frame checks in the verification section before publishing or reporting completion.

When changing trim timing or total sequence length, update `animation.durationInSeconds` to match the final timeline exactly (`totalFrames / fps`). Do not tell the user a clip is 18s while returning a 20s animation.

If the user asks for a duration such as 30 seconds, set `animation.durationInSeconds` to that requested duration and build scene `from` / `durationInFrames` values inside that total. Never leave `durationInSeconds: 1` on a multi-scene timeline.

## Remotion APIs

Available APIs include all exports from `remotion`, `@remotion/media`, `@remotion/paths`, and `@remotion/noise`.

- Do not import or `require()` Remotion packages, destructure from `window.Remotion`, or write `Remotion.AbsoluteFill`. All APIs are already in scope. Use `<AbsoluteFill>`, `<Video>`, `<Sequence>`, and hooks directly.
- Name the main exported component `Composition`. Helper components are allowed, but the renderable timeline should be `function Composition(props) { ... }`.
- Do not use ES module syntax inside the returned composition code. Never write
  `import ...` or `export default ...`. The composition code should define
  `function Composition(props) { ... }` in the shared runtime scope and return
  that via the `{ type: 'render', code, ... }` wrapper.
- Only `Composition(props)` may read `props` directly. Helper components must receive every value they use as function parameters, e.g. `function TitleCard({ title, subtitle }) { ... }`; never reference outer `props` inside `TitleCard`, `Scene`, `Card`, or other helpers.
- Use Remotion `<Img>`, never HTML `<img>`.
- Subtitles, kinetic text, and scene labels are authored directly inside this
  composition. The harness does not provide a universal subtitle overlay or
  impose shared styling. When narration is present, follow
  `skills/_shared/spoken-caption.md` and use the persisted `transcribe_audio`
  result under `skills/_shared/speech-clock.md` as the authoritative Speech
  Clock.
  Convert cue seconds to frames once at the Composition FPS, then drive
  `<Sequence>` ranges, subtitle activation, visual emphasis, and music ducking
  from those same ranges. A linked visual scene must not end before its
  narration cue ends. Do not replace measured cue ranges with planned Script
  timing, estimated reading speed, or equal scene lengths. Wording, grouping,
  placement, typography, and motion remain specific to the current Composition.
- For generated audiovisual clips, preserve the embedded soundtrack when adding
  editable text or graphics. Do not mute the clip or duplicate its speech in an
  additional audio layer. Native captions that already pass review do not need
  a second caption layer.
- When the active TikTok Skill uses its source-footage default audio route, every source
  `<Video>` and `<OffthreadVideo>` must be explicitly silent with `volume={0}`
  (or an equivalent deterministic mute). Use the one generated mixed VO+BGM
  master as the only audible layer. Its persisted `transcribe_audio` cue sheet
  drives spoken captions, linked scene ranges, and semantic visual beats;
  planned Script timing or BGM rhythm cannot replace measured speech timing.
- Each subtitle cue must have exactly one visible text host and one
  non-overlapping active range. If the current concept intentionally uses a
  caption background or border, apply it to that host or to a wrapper that
  contains no second copy of the text. Never stack
  a raw caption, editable mirror, or duplicate subtitle track over the same cue.
  At each cue midpoint, confirm that one glyph silhouette is visible, not two
  slightly offset copies.
- Every `interpolate` input range must be strictly increasing. Build caption
  fades from the cue's actual frame duration. For a cue covering `[start, end)`
  with equal fades, let `n = end - start` and use cue-local frames. For 1–2
  frames, keep the text fully visible. Otherwise cap a positive integer
  `fadeFrames` with `f = Math.min(fadeFrames, Math.floor((n - 1) / 2))`, then
  interpolate `[0, f, n - f, n]` to `[0, 1, 1, 0]` with both sides clamped.
  For unequal fades, size each ramp to fit or take the minimum of two separate
  clamped ramps with positive-width ranges. Preserve the cue's text and timing
  and the existing animation on cues long enough for the intended fades.
- For narrated compositions, partition each non-empty `subtitleSyncEvidence`
  section's measured words into one or more consecutive semantic micro-cues.
  Each micro-cue gets one visible spoken-caption host and the measured range of
  its own first and last word. Concatenating the flattened micro-cue texts in
  order must reproduce the complete section text with no dropped, duplicated,
  paraphrased, or reordered word. A Script/ASR section is not required to stay
  inside one caption card. Editorial hooks, scene labels, `Headline`, and
  `KineticTitle` components do not satisfy spoken-caption coverage. Narration
  with empty section evidence or an empty micro-cue partition must be repaired
  before publish.
- At phone size, each ordinary micro-cue should read as one glance. An ordinary
  cue settling into three dense lines signals a failed partition: split it at a
  measured clause, emphasis, or breath boundary, or tighten and regenerate the
  VO. Preserve deliberate quotations or legal copy only when the concept gives
  them enough hold time.
- Keyword emphasis must select text inside that spoken cue. A boolean accent
  that recolors the entire caption host is not semantic word emphasis; keep
  ordinary words quieter and make the chosen substring visibly distinct.
  Styling must preserve the complete cue text exactly once. Remember that
  `text.split(keyword)` removes the keyword: explicitly render the prefix,
  highlighted match, and suffix (or use a capturing tokenizer), and render the
  full cue unchanged when the match is absent. Never let the accent shape
  survive while the actual emphasized word disappears.
  Keep a compact emphasized substring atomic: wrap only that substring with
  `display: 'inline-block'` and `whiteSpace: 'nowrap'` so CJK or other text
  cannot break inside the highlighted word. This does not permit the full
  caption prose to use `nowrap`.
- Multi-line subtitles must also be collision-free inside that one host after
  the intended font has loaded at final canvas size. Neighboring glyph rows may
  not touch or overprint, and a cloned per-line background, pill, border, or
  shadow may not cover text on an adjacent line. Keep typography
  composition-specific: fix the local line-height, padding, width, font size,
  authored line break, or backing-shape strategy instead of introducing one
  global line-height constant or universal caption renderer. Verify the stable
  dense frame and the largest animated state, not only the cue data.
- Long single-line subtitles must fit completely inside their platform-safe
  bounds at the settled final font metrics. Do not use `whiteSpace: 'nowrap'`
  or off-canvas overflow to preserve prose on one line; author a break or adjust
  the local measure and type size. Preview the stable midpoint of every spoken
  cue, including the longest single-line cue, rather than sampling only scenes.
- Do not put `display: inline` + `box-decoration-break: clone` around
  auto-wrapped subtitle prose. Lambda Chromium can fragment and paint that
  backing differently from the interactive Preview, especially on scaled
  exports. When the current concept actually needs a backing, use one wrapping
  `inline-block` shape (`maxWidth: '100%'`) or explicit authored line boxes in a
  column with real vertical gap when separate per-line shapes are essential. Do
  not rely on browser auto-wrap plus cloned inline padding. This export safeguard
  is not a reason to add a backing to text-only, outlined, shadowed, or
  selectively blocked type.
- A black subtitle plaque, colored left rail, lower-left anchor, Inter-like
  grotesk, or repeated pop is never a default package. Use any of them only
  when the current concept earns it; do not reproduce the same combined
  caption treatment across unrelated compositions.
- Interactive Player typography is provisional until the pinned font resources
  used by server/Lambda rendering have settled. Use `preview_frame` for the
  Agent's composition gate because it waits for those pinned resources. Studio
  MP4 export completes asynchronously after the Agent turn, so do not pretend
  to extract final frames before they exist. Batch, CLI, human, or later-turn
  acceptance should extract every spoken cue midpoint, including corresponding
  long single-line, multi-line, and backed-caption frames, from the encoded MP4.
  If they differ from settled Preview, repair the same
  editable Composition and materialize again; render success is not typography
  acceptance.
- Closing copy, CTA, or a final reveal must reach its completed state before the
  timeline ends. Preview the last visible frame and the frame half a second
  earlier; do not approve a close whose animation merely runs out of frames.
- Visible line breaks must render as line breaks, never as the two characters
  `\\n`. Store intended breaks as actual line feeds or explicit authored lines,
  not backslash escapes in editable props. The shared Preview/export runtime
  normalizes escaped newlines at renderer input and DOM text leaves as a safety
  net, but the resolved props and closing frame still require review because
  line count changes the element's bounding box and platform-safe placement.
- Prefer Remotion `<Video>` or `<OffthreadVideo>`. Lowercase HTML `<video>` is
  also accepted and normalized by the harness to the injected,
  frame-synchronized `<Video>` component.
- Decoder selection is owned by the preview/export runtime, independent of
  whether the source used `<Video>` or `<OffthreadVideo>`.
- Use `<Sequence>` for every scene or clip so media mounts only when needed.
- At every scene join, ensure the outgoing and incoming visual layers cover
  their complete declared frame ranges after `trimBefore`, `trimAfter`, and
  `playbackRate` are applied. Preview the frames on both sides of each join;
  rounding or an exhausted media range must not expose an accidental black
  frame between otherwise full-bleed scenes.
- `useCurrentFrame()` inside a `<Sequence>` is already local to that Sequence.
  Do not subtract the Sequence's `from` value again; doing so keeps later-scene
  overlays at negative time and can silently hide every title/subtitle after
  the first scene.
- Use `trimBefore`, `trimAfter`, `playbackRate`, and `volume` on `<Video>` for non-destructive timeline edits.
- Never use `startFrom` or `endAt` for `<Video>` trimming in Makaron compositions. They are deprecated/unsafe in this runtime and can make every sequenced clip restart from the first frame. Use `trimBefore={sourceStartFrame}` and `trimAfter={sourceEndFrame}` instead.
- When multiple `Sequence`s reuse one source prop with different trim ranges,
  add `data-editable-ignore` to each ranged `<Video>`. Never assign the same
  `data-editable` id to all of them: one GUI trim prop would override every
  per-clip `trimBefore` and restart each cut at source frame zero. Keep the URL
  as a top-level prop and the ranges in editable composition code.
- Use `AbsoluteFill`, `interpolate`, `spring`, `Easing`, `useCurrentFrame`, and `useVideoConfig` for animation.

Video trimming example:

```jsx
<Sequence from={0} durationInFrames={120}>
  <Video
    src={props.clipA}
    trimBefore={30}
    trimAfter={150}
    style={{ width: '100%', height: '100%', objectFit: 'cover' }}
  />
</Sequence>
```

Multi-clip timeline pattern:

```jsx
const clips = [
  { src: props.clipA, from: 0, duration: 120, trimBefore: 30 },
  { src: props.clipB, from: 120, duration: 150, trimBefore: 0 },
];

return (
  <AbsoluteFill>
    {clips.map((clip, i) => (
      <Sequence key={i} from={clip.from} durationInFrames={clip.duration}>
        <Video
          src={clip.src}
          trimBefore={clip.trimBefore}
          data-editable-ignore
          style={{ width: '100%', height: '100%', objectFit: 'cover' }}
        />
      </Sequence>
    ))}
  </AbsoluteFill>
);
```

## Editable Composition Contract

Editable is the default for every composition. Write natural React; the runtime
discovers visible text/media sinks, infers the Editable Manifest, and
instruments ordinary JSX. Do not write an `editables` array or editor-specific
IDs for new work.

The common path is normal React:

```jsx
function Composition(props) {
  return (
    <AbsoluteFill>
      <h1>{props.title}</h1>
      <Img src={props.heroImage} style={{ width: 720, height: 900 }} />
      <Video src={props.clip} style={{ width: 1080, height: 1920 }} />
    </AbsoluteFill>
  );
}
```

Rules:
- Prefer top-level props for intentional content/data APIs, primary media URLs,
  and values that a later props-only patch should update.
- Ordinary JSX literals, local const strings, static scene arrays,
  primitive label arrays rendered with `.map`, `props.scenes` collections, and
  values passed through reusable helper components are accepted. The compiler
  promotes their visible leaves into stable editable props automatically.
- Render each primary image/video through `<Img>` or `<Video>` with a real,
  measurable visual box. Media prop reads are inferred automatically.
- One host represents one logical text field. Do not render two different text
  props directly inside the same host.
- Do not put visible text directly inside `<AbsoluteFill>` or `<Sequence>`; use
  a real text element so the editor gets its actual box.
- Reusing a media URL is fine, but each independently movable layer needs its
  own prop key.
- Keep decorative overlays non-interactive with `pointerEvents: 'none'`.
- For intentionally non-editable visible UI chrome, use
  `data-editable-ignore` on its semantic host. Do not use it to hide normal
  titles, subtitles, captions, labels, stats, or brand copy from the editor.
- If coverage reports a genuinely runtime-computed text sink it cannot
  identify, move only that value to a prop or add one explicit
  `data-editable` on its real visual host. Do not redesign the whole
  composition around editor metadata.
- `compositionWorkspace.status="ready"` means the draft is mechanically valid
  and remains previewable/publishable even if the tool also returns non-blocking
  editable advisories. Do not rewrite scenes merely to clear advisories. Make a
  local adjustment only when preview or coverage shows an intentional visible
  field is actually missing.
- Editable coverage is opportunistic and fail-soft. Never patch otherwise
  correct visual code only to satisfy editable metadata, never add one static
  `data-editable` id to a reusable media helper, and never delay publishing for
  an editable-only diagnostic. The harness keeps every proven field and safely
  leaves uncertain fields non-editable.

Ordinary reusable React components work without editor-specific parameters:

```jsx
function Chapter({ year, title, description, image }) {
  return (
    <section>
      <div>{year}</div>
      <h1>{title}</h1>
      <p>{description}</p>
      <Img src={image} />
    </section>
  );
}

<Chapter
  year={props.yearOne}
  title={props.titleOne}
  description={props.descriptionOne}
  image={props.imageOne}
/>
```

The compiler follows prop values, literal values, and scene-record fields
through helper parameters to their real text and media leaves. Name components
for the composition, not for the editor; do not add `id`, `editableId`, marker
props, or an `editables` array to ordinary helpers.

Use `data-editable` only for custom runtime ownership that coverage explicitly
cannot infer. Put it on the real visual host, never on a full-canvas structural
ancestor. Legacy explicit `editables` metadata remains accepted when patching
an old composition, but new output should omit it. If inference is incomplete,
publish the correct composition with fewer editables instead of rewriting it.

Video trim is non-destructive and belongs to the selected video node:

```jsx
<Video
  src={props.heroVideo}
  trimBefore={30}
  trimAfter={180}
  style={{ width: '100%', height: '100%', objectFit: 'cover' }}
/>
```

The editor persists later trim changes by the inferred video node id. Do not
create composition-wide trim fields or wrap the whole timeline as one video
editable.

For numbered source parts, the first `compositionMetadata` needs dimensions,
`props`, and animation. Omit `editables`; the assembled composition infers and
persists its Manifest automatically.

## Composition Quality

Think like an editor and motion designer:
- The cut, trim, and scene order should be driven by the source media.
- Text is part of the composition, not a small caption. It should be readable and tied to the scene.
- Avoid generic templates that would fit any media.
- Use overlays, motion, typography, and timing only when they support the footage.
- End with visible content. Do not fade to pure black unless explicitly requested.

For static visuals, use `generate_image` instead of Remotion unless editability or animation is required.

## Mobile Safety

- Wrap each scene or clip in `<Sequence>`. Avoid mounting all images or videos at once with opacity toggles.
- Keep simultaneous `<Img>` elements low; avoid duplicate blurred image backgrounds.
- Prefer CSS gradients for atmosphere instead of a second blurred media layer.
- Animate `transform` and opacity, not layout properties.
- Keep filter stacks and shadows modest for iOS Safari.
- Fonts are pinned assets shared by Player, Sandbox preview, and Lambda export. You may use any exact family name available in Google Fonts (for example `Bungee Spice`, `Cormorant Garamond`, or `Noto Sans SC`); Makaron discovers and pins it on demand before rendering.
- Makaron pins fonts by reading string literals: an inline `fontFamily: "'Noto Serif SC', serif"`, a constant or helper prop holding such a stack (`const SERIF = "'Noto Serif SC', serif"`), or an exact family name in code or props. A family built at runtime (template interpolation, concatenated or computed names) cannot be pinned. If a `run_code` or `preview_frame` result reports a Font check, missing CJK text in frames comes from that unpinned family, not from a font-loading race: fix the named `fontFamily`.
- Never use `Arial`, `Helvetica`, `Times New Roman`, `PingFang SC`, `Microsoft YaHei`, `STKaiti`, `Kaiti SC`, `KaiTi`, `Didot`, `Bodoni 72`, or another local/system font name. Local fonts differ between macOS and Linux; an inline `fontFamily` literal with one is rejected, and one reached through a variable is reported as a Font check.
- For an old composition only, migrate a legacy family by persisting an explicit top-level `fontSubstitutions` map in the design payload (for example `{ "STKaiti": "Ma Shan Zheng", "Didot": "GFS Didot", "Arial": "Inter" }`). This is a product/design decision, not a runtime alias. New compositions must use the exact Google Fonts family directly.

## Verification

After render or patch:
- Review code shape and media references first.
- Use `preview_frame` when visual verification is needed.
- A `preview_frame` screenshot is a publishable workspace image. If the user wants that exact frame on the timeline, call `write_file({ fromWorkspaceOutputs: true, mediaType: "image", limit: 1 })` or pass the returned `workspacePath`; do not route it through an image model.
- Visual verification is required for transitions, subtitles, overlays, trim timing, cropping, or any composition you are about to publish to the timeline.
- If `preview_frame` returns an image or no explicit textual error, do not infer a Remotion compatibility failure from missing prose. Continue by patching if needed, then save/publish the composition.
- If `preview_frame` returns an explicit infrastructure error twice for the same mechanically valid draft, do not rewrite the composition again or stop a requested MP4 delivery. Publish the saved draft, materialize the MP4, and disclose that frame preview was unavailable; the exported file becomes the next QA artifact.
- For trim edits, verify the final `animation.durationInSeconds` matches the actual total frame count before saving or publishing.
- Capture stable middle frames for each scene. For new or changed animated subtitles, sample the first and last active frames (`start` and `end - 1`) of the shortest cue using each fade formula. Use composition frame numbers including parent Sequence offsets. Pass the exact saved `design_path` and use `frame` for a single sample or `frames` for a contact sheet. Include a readable cue midpoint when it fits in the sheet.
- If a sampled frame reports an invalid `interpolate` range, patch the failing call in the saved composition, then preview the affected frames on the patched draft before `publish_draft` or `materialize_media`.
- Check subject cropping, text readability, overlay placement, and final frame content.
- When the user should receive an editable composition, call `publish_draft` with the exact persisted `design_path` after QA. A draft preview is not a published timeline Snapshot. `materialize_media({ publish: true })` publishes the MP4 only and does not replace this step.
