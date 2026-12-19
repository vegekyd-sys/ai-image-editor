import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { SEEDANCE_SELECTION } from '@/lib/seedance-selection'
import { resolveAgentVideoSelection, resolveVideoGenerationRoute } from '@/lib/video-model-capabilities'

const flash = 'seedance-2.6-flash'

it('keeps the family choice consistent across chat, video skills and CLI guidance', () => {
  expect(SEEDANCE_SELECTION).toContain(flash + ' at 720p')
  for (const file of [
    'src/lib/prompts/agent.md', 'src/lib/prompts/video-submission.md',
    'src/skills/ai-video-gen/SKILL.md', 'src/skills/video-edit/SKILL.md',
    'packages/makaron-cli/skills/makaron/SKILL.md',
  ]) {
    const guide = readFileSync(file, 'utf8')
    expect(guide, file).toMatch(/(?:only Seedance|unversioned Seedance).{0,45}seedance-2\.6-flash.{0,105}720p/)
    expect(guide, file).not.toContain('Seedance family requests default to Eco')
  }
})

it.each([5, 25])('keeps Seedance Flash at 720p across Auto duration bands for %ss', duration => {
  const selection = resolveAgentVideoSelection({ appAuto: true, toolModel: flash, duration })
  expect(resolveVideoGenerationRoute(selection)).toMatchObject({
    model: flash, resolution: '720p', provider: 'evolink-seedance26',
  })
})

it('respects explicit HD and model selections and keeps historical 2.0 IDs intact', () => {
  const selected = resolveAgentVideoSelection({ appAuto: false, appModel: 'seedance-2.6',
    appResolution: '1080p', toolModel: flash, toolResolution: '720p' })
  expect(selected).toMatchObject({ model: 'seedance-2.6', resolution: '1080p', locked: true })
  expect(resolveVideoGenerationRoute({model: 'seedance'}).providerModel).toBe('seedance-2.0-reference-to-video')
})
