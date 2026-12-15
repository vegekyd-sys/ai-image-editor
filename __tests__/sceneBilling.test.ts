import { strict as assert } from 'node:assert'
import { afterEach, test, vi } from 'vitest'
import * as service from '@/lib/supabase/service'
import * as credits from '@/lib/billing/credits'
import * as signup from '@/lib/billing/signup-credits'
import { randomUUID } from 'node:crypto'
import { priceSceneEvent, sceneEvent } from '@/lib/billing/scene-pricing'
import { POST } from '@/app/api/internal/scene-billing/route'

const base = { run_id: randomUUID(), project_id: 'prj_a' }
const ranking = { step: 'ranking', model: 'semantic-ranker-default@latest', records: 21, usd: 0.001 }
const lookup = async () => ({
  model_id: 'deepseek/deepseek-flash', display_name: 'Flash', input_per_1m: 0.3,
  output_per_1m: 1.2, cache_read_per_1m: 0.006, markup: 2, is_active: true,
})
const agent = { step: 'agent', model: 'deepseek-flash', at: '2026-12-14T02:00:00.000Z',
  input: 1_000, cached: 100, output: 500 }

test('nested searches and timed DeepSeek cache rates are summed before applying one markup', async () => {
  const event = sceneEvent.parse({ ...base, operation: 'agent', calls: [ranking, ranking, ranking, ranking, agent] })
  const quote = await priceSceneEvent(event, lookup)
  assert.equal(quote.models, 'semantic-ranker-default@latest, deepseek-flash')
  assert.equal(quote.details.usd, 0.0048706)
  assert.equal(quote.units, 60_000)
  await assert.rejects(priceSceneEvent(event, async () => null))
  const weekend = sceneEvent.parse({ ...base, operation: 'agent', calls: [{ ...agent, at: '2026-12-13T02:00:00.000Z' }] })
  assert.equal((await priceSceneEvent(weekend, lookup)).details.usd, 0.0004353)
})

test('prices are independent of client amounts, no unknown rate or missing duration becomes free', async () => {
  const video = { media: 'video', version: 'scene-v1', models: ['gemini-3.8-flash', 'gemini-embedding-2'] }
  const event = sceneEvent.parse({ ...base, operation: 'upload', upload: video })
  await assert.rejects(priceSceneEvent(event))
  assert.equal((await priceSceneEvent(sceneEvent.parse({ ...event, upload: { ...video, duration_ms: 1500 } }))).units, 30_000)
  assert.throws(() => sceneEvent.parse({ ...event, credits: 0 }))
  assert.throws(() => sceneEvent.parse({ ...base, operation: 'search', calls: [{ ...ranking, usd: -1 }] }))
  await assert.rejects(priceSceneEvent(sceneEvent.parse({ ...base, operation: 'search', calls: [{ ...ranking, usd: undefined }] })))
  assert.equal((await priceSceneEvent(sceneEvent.parse({ ...base, operation: 'search', calls: [] }))).units, 0)
})

test('verified subscription media is logged at zero, mixed videos use only API time', async () => {
  const media = { version: 'scene-v1', models: ['gemini-3.8-flash-n', 'gemini-embedding-2'] }
  const video = { ...media, media: 'video', duration_ms: 90_000 }
  const image = { ...media, media: 'image' }
  const price = async (upload: object) => priceSceneEvent(sceneEvent.parse({ ...base, operation: 'upload', upload }))
  for (const item of [image, video]) {
    const result = await price({ ...item, via: 'subscription' })
    assert.equal(result.units, 0)
    assert.deepEqual(result.details, { ...item, via: 'subscription', rate: 0 })
    assert.equal(result.models, media.models.join(', '))
    assert.equal((await price({ ...item, via: 'api' })).units, (item === image ? 2 : 30) * 60_000)
  }
  const mixed = await price({ ...video, via: 'mixed', api_duration_ms: 15_000 })
  assert.equal(mixed.units, 5 * 60_000)
  assert.deepEqual(mixed.details, { ...video, via: 'mixed', api_duration_ms: 15_000, rate: 20 })
  for (const invalid of [
    { ...image, via: 'mixed', api_duration_ms: 1 }, { ...video, via: 'mixed' },
    { ...video, via: 'mixed', api_duration_ms: 90_000 }, { ...video, via: 'mixed', api_duration_ms: 0 },
    { ...video, via: 'subscription', api_duration_ms: 1 }, { ...video, api_duration_ms: 1 },
    { ...video, via: 'unknown' }, { ...video, via: 'subscription', duration_ms: undefined },
  ]) await assert.rejects(price(invalid))
})

test('subscription query steps cost zero without waiving paid search or Agent calls', async () => {
  const plan = { step: 'plan', model: 'gemini-3.8-flash-n', via: 'subscription', usd: 0 }
  const price = async (operation: string, calls: object[]) =>
    priceSceneEvent(sceneEvent.parse({ ...base, operation, calls }), lookup)
  assert.equal((await price('search', [plan])).units, 0)
  assert.equal((await price('search', [plan, ranking])).units, 60_000)
  assert.equal((await price('agent', [plan, agent])).units, (await price('agent', [agent])).units)
  await assert.rejects(price('search', [{ ...plan, usd: 0.01 }]))
  await assert.rejects(price('agent', [{ ...agent, via: 'subscription' }]))
})

test('internal route rejects untrusted callers and raw keys before any database access', async () => {
  const before = process.env.SCENE_BILLING_SECRET
  const secret = randomUUID()
  try {
    process.env.SCENE_BILLING_SECRET = secret
    const send = (key: string) => POST(new Request('http://localhost', { method: 'POST',
      headers: { authorization: 'Bearer ' + key }, body: JSON.stringify({ action: 'identify', key: 'not-a-hash' }) }))
    assert.equal((await send('invalid')).status, 401)
    assert.equal((await send(secret)).status, 422)
    delete process.env.SCENE_BILLING_SECRET
    assert.equal((await send('undefined')).status, 401)
  } finally {
    if (before) process.env.SCENE_BILLING_SECRET = before
    else delete process.env.SCENE_BILLING_SECRET
  }
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

const user = randomUUID()

function setupApi(admin: unknown) {
  const secret = randomUUID()
  vi.stubEnv('SCENE_BILLING_SECRET', secret)
  vi.spyOn(service, 'getSupabaseAdmin').mockReturnValue(admin as ReturnType<typeof service.getSupabaseAdmin>)
  vi.spyOn(credits, 'isBillingEnabled').mockResolvedValue(true)
  return (body: object) => POST(new Request('http://localhost', {
    method: 'POST', headers: { authorization: 'Bearer ' + secret }, body: JSON.stringify(body),
  }))
}

test('only confirmed users are activated and returning users do not claim a new grant', async () => {
  const grant = vi.spyOn(signup, 'initializeSignupCredits').mockResolvedValue({ credits: 50, trialRequired: false })
  const upsert = vi.fn().mockResolvedValue({ error: null })
  const getUserById = vi.fn().mockResolvedValueOnce({ data: { user: {} } })
    .mockResolvedValue({ data: { user: { email_confirmed_at: 'verified' } } })
  const profile = vi.fn().mockResolvedValueOnce({ data: null }).mockResolvedValueOnce({ data: null })
    .mockResolvedValue({ data: { activated: true } })
  const send = setupApi({
    auth: { admin: { getUserById } },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: profile }) }), upsert }),
  })
  const action = { action: 'activate', user_id: user }
  assert.equal((await send(action)).status, 403)
  assert.equal(grant.mock.calls.length, 0)
  assert.equal((await send(action)).status, 200)
  assert.equal((await send(action)).status, 200)
  assert.equal(grant.mock.calls.length, 1)
  assert.equal(grant.mock.calls[0][0].userId, user)
  assert.equal(upsert.mock.calls.length, 1)
  assert.equal(upsert.mock.calls[0][0].id, user)
})

test('history excludes expired trial credits and never presents a plan lookup failure as no subscription', async () => {
  const readPlan = vi.fn().mockResolvedValueOnce({ error: new Error('read failed') })
    .mockResolvedValue({ data: { status: 'active', provider: 'apple', plan_id: 'pro', billing_interval: 'year' } })
  const send = setupApi({
    from: (table: string) => {
      const chain = {
        select: () => chain, order: () => chain, in: () => chain,
        eq: (name: string, id: string) => {
          if (name === 'user_id') assert.equal(id, user)
          return chain
        },
        maybeSingle: table === 'subscriptions' ? readPlan : () => ({ data: {
          balance: 75, trial_balance: 25, trial_expires_at: '2000-01-01T00:00:00Z',
        } }),
        range: () => ({ data: [] }),
      }
      return chain
    },
  })
  const action = { action: 'history', filter: 'purchases', offset: 0, user_id: user }
  assert.equal((await send(action)).status, 503)
  const receipt = await (await send(action)).json()
  assert.equal(receipt.balance, 50)
  assert.equal(receipt.trial, undefined)
  assert.equal(receipt.subscription.plan, 'pro')
  assert.equal(receipt.subscription.provider, 'apple')
})

test('settlement uses database idempotency and distinguishes insufficient credits from outages', async () => {
  const rpc = vi.fn().mockResolvedValueOnce({ error: { code: 'P0001', message: 'insufficient_credits' } })
    .mockResolvedValueOnce({ error: { code: 'unavailable' } })
    .mockResolvedValue({ data: { charged: 1, replayed: true } })
  const send = setupApi({ rpc })
  const action = { action: 'settle', user_id: user, event: { ...base, operation: 'search', calls: [ranking] } }
  assert.equal((await send(action)).status, 402)
  assert.equal((await send(action)).status, 503)
  assert.deepEqual(await (await send(action)).json(), { charged: 1, replayed: true })
  const [name, params] = rpc.mock.calls[2]
  assert.equal(name, 'settle_scene_usage')
  assert.equal(params.p_user_id, user)
  assert.equal(params.p_run_id, base.run_id)
  assert.equal(params.p_units, 60000)
})
