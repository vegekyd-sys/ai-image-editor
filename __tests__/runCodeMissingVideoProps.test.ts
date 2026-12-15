// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createTools, type AgentContext } from '@/lib/agent-tools'
import { validateDesign } from '@/lib/design-harness'

const files = vi.hoisted(() => new Map<string, string>())
vi.mock('@/lib/workspace', () => ({
  readFile: async (path: string) => files.has(path) ? { content: files.get(path) } : null,
  writeFile: async (path: string, content: string) => {
    files.set(path, content)
    return { success: true, storageUrl: `https://workspace.test/${path}` }
  },
}))

const path = 'project/code/scene.jsx'
const code = `
function FullClip({ src, rate }) {
  const style = { width: '100%' };
  return <Video src={src} playbackRate={rate} style={style} muted />;
}
function HookScene({ clip, title }) {
  const frame = useCurrentFrame();
  return <AbsoluteFill><FullClip src={clip} /><div>{title}</div></AbsoluteFill>;
}
function Composition(props) {
  return <AbsoluteFill>
    <Audio src={props.voice} />
    {props.cues.map(function (cue) { return <span key={cue}>{cue}</span>; })}
    <Sequence from={0} durationInFrames={50}><HookScene clip={props.driveClip} title={props.name} /></Sequence>
    <Sequence from={50} durationInFrames={50}><FullClip src={props.familyClip} /></Sequence>
  </AbsoluteFill>;
}`
const bindings = { driveClip: '<<<media_1>>>', familyClip: '<<<media_2>>>' }
const animation = { fps: 25, durationInSeconds: 4 }
const previous = {
  code: 'function Composition(props) { return <div>{props.name}</div>; }',
  width: 320, height: 180, animation, props: { voice: 'https://example.invalid/voice.mp3', name: 'Title', cues: ['Intro'] },
}

function setup() {
  const query = { select: () => query, eq: () => query, order: () => query, data: [] }
  const ctx = {
    userId: 'owner', projectId: 'project',
    snapshotImages: ['https://example.invalid/drive.mp4', 'https://example.invalid/family.mp4'],
    supabase: { from: () => query },
    __lastDesignPayload: previous,
  }
  const tools = createTools(ctx as unknown as AgentContext, { spec: { provider: 'test', supportsImageInput: true } } as never)
  const execute = tools.run_code.execute!
  const run = async (input: Parameters<typeof execute>[0]) =>
    await execute(input, { toolCallId: 'run', messages: [], context: {} }) as { code_path?: string; content: string }
  return { ctx, run }
}

describe('run_code required video props', () => {
  beforeEach(() => files.clear())

  it('rejects stale inherited props before saving or previewing and accepts a retry with media bindings', async () => {
    const { ctx, run } = setup()
    files.set(path, code)
    const input = { runtime: 'composition' as const, code_path: path }
    const failed = await run(input)
    expect(failed.content).toContain('props["driveClip"]')
    expect(failed.content).toContain('props["familyClip"]')
    expect(failed.content).toContain('composition.props')
    expect(failed.content).toContain('run_code')
    expect([...files.keys()]).toEqual([path])
    expect(ctx.__lastDesignPayload).toBe(previous)
    expect(ctx).not.toHaveProperty('__pendingDesign')

    const result = await run({ ...input, composition: {
      width: 320, height: 180, animation,
      props: { ...previous.props, ...bindings },
    } })
    const props = { ...previous.props, driveClip: ctx.snapshotImages[0], familyClip: ctx.snapshotImages[1] }
    expect(JSON.parse(files.get(result.code_path!)!)).toMatchObject({ props })
    expect(ctx).toMatchObject({ __pendingDesign: { props }, __pendingDesignPublished: false })
  })

  it('leaves the source file and last good draft intact on a bad patch', async () => {
    const { ctx, run } = setup()
    files.set(path, previous.code)
    files.set('project/drafts/latest-composition.json', JSON.stringify(previous))
    const before = new Map(files)
    const patch = (props?: typeof bindings) => run({
      runtime: 'composition', code_path: path,
      code: `return { type: 'patch', edits: ${JSON.stringify([{ old: previous.code, new: code }])}, props: ${JSON.stringify(props)} };`,
    })
    const result = await patch()
    expect(result.content).toContain('props["driveClip"]')
    expect(result.content).toContain('props["familyClip"]')
    expect(files).toEqual(before)
    expect(ctx.__lastDesignPayload).toBe(previous)
    expect(ctx).not.toHaveProperty('__pendingDesign')

    const retry = await patch(bindings)
    expect(files.get(path)).toBe(code)
    expect(JSON.parse(files.get(retry.code_path!)!)).toMatchObject({
      props: { ...previous.props, driveClip: ctx.snapshotImages[0], familyClip: ctx.snapshotImages[1] },
    })
  })

  it('treats an omitted props object as empty for a new draft', () => {
    expect(validateDesign({ code: 'function Composition(props){return <Video src={props.mainClip} />}' }))
      .toContain('props["mainClip"]')
  })

  it('still reports required videos when the entire payload including the mapped cues is absent', () => {
    const error = validateDesign({ code, animation })
    expect(error).toContain('props["driveClip"]')
    expect(error).toContain('props["familyClip"]')
  })

  it('reports just the late missing clip', () => {
    const draft = { code, animation, props: { ...previous.props, driveClip: 'drive.mp4' } }
    const error = validateDesign(draft)
    expect(error).toContain('props["familyClip"]')
    expect(error).not.toContain('driveClip')
  })
})
