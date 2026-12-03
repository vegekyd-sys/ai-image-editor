import { describe, expect, it } from 'vitest'
import { generateAnimationHarness } from './helpers/generateAnimationHarness'

describe.each(['kling-4', 'kling-4-flash'])('%s edit audio admission', model => {
  function setup() {
    const h = generateAnimationHarness()
    h.ctx.videoModel = model
    const videoUrl = 'https://example.com/source.mp4'
    h.rows[0] = { id: 'source', type: 'video', video_meta: { videoUrl, duration: 10, width: 1280, height: 720 } }
    return { h, input: { model, duration: 10, story_prompt: 'Recolor <<<media_1>>>.', video_operation: 'edit' } }
  }

  it.each([{ generate_audio: true }, { keep_original_sound: false }])('rejects unsupported audio options before precharge: %j', async audio => {
    const { h, input } = setup()
    const result = await h.tool.execute({ ...input, ...audio })
    expect(result).toMatchObject({ success: false, message: expect.stringContaining('generated replacement audio is not supported') })
    expect(h.requireCredits).not.toHaveBeenCalled()
    expect(h.deductFixedCredits).not.toHaveBeenCalled()
    expect(h.refundCredits).not.toHaveBeenCalled()
    expect(h.createVideo).not.toHaveBeenCalled()
  })

  it('keeps supported source-audio edits on the one-submission path', async () => {
    const { h, input } = setup()
    const result = await h.tool.execute({ ...input, keep_original_sound: true })
    expect(result).toMatchObject({ success: true })
    expect(h.deductFixedCredits).toHaveBeenCalledTimes(1)
    expect(h.createVideo).toHaveBeenCalledTimes(1)
    expect(h.createVideo).toHaveBeenCalledWith(expect.objectContaining({ videoOperation: 'edit', keepOriginalSound: true }))
  })
})
