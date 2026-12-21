import { afterAll, describe, expect, it } from 'vitest'

const previousSecret = process.env.GROK_SUBSCRIPTION_RELAY_SECRET
const previousOwner = process.env.GROK_SUBSCRIPTION_OWNER_USER_ID
const previousAllowed = process.env.GROK_SUBSCRIPTION_ALLOWED_USER_IDS
const previousBuildVersion = process.env.GROK_BUILD_CLIENT_VERSION
process.env.GROK_SUBSCRIPTION_RELAY_SECRET = 'relay-secret'
process.env.GROK_SUBSCRIPTION_OWNER_USER_ID = 'owner-id'
process.env.GROK_SUBSCRIPTION_ALLOWED_USER_IDS = 'test-user-id'
delete process.env.GROK_BUILD_CLIENT_VERSION

const relayModulePath = '../services/grok-subscription-relay/server.mjs?relay-auth-test'
const {
  buildGrokAgentHeaders,
  createRelaySignature,
  normalizeGrokUsage,
  verifyRelayRequest,
} = await import(relayModulePath)

afterAll(() => {
  if (previousSecret === undefined) delete process.env.GROK_SUBSCRIPTION_RELAY_SECRET
  else process.env.GROK_SUBSCRIPTION_RELAY_SECRET = previousSecret
  if (previousOwner === undefined) delete process.env.GROK_SUBSCRIPTION_OWNER_USER_ID
  else process.env.GROK_SUBSCRIPTION_OWNER_USER_ID = previousOwner
  if (previousAllowed === undefined) delete process.env.GROK_SUBSCRIPTION_ALLOWED_USER_IDS
  else process.env.GROK_SUBSCRIPTION_ALLOWED_USER_IDS = previousAllowed
  if (previousBuildVersion === undefined) delete process.env.GROK_BUILD_CLIENT_VERSION
  else process.env.GROK_BUILD_CLIENT_VERSION = previousBuildVersion
})

function signedRequest(overrides: { userId?: string; signature?: string } = {}) {
  const body = Buffer.from('{"model":"grok-imagine-video-1.5"}')
  const timestamp = Date.now().toString()
  const requestId = `request-${Math.random()}`
  const userId = overrides.userId ?? 'owner-id'
  const signature = createRelaySignature({
    method: 'POST',
    pathname: '/v1/videos/generations',
    timestamp,
    requestId,
    userId,
    body,
    secret: 'relay-secret',
  })
  return {
    method: 'POST',
    pathname: '/v1/videos/generations',
    body,
    headers: {
      'x-makaron-relay-timestamp': timestamp,
      'x-makaron-relay-request-id': requestId,
      'x-makaron-relay-user-id': userId,
      'x-makaron-relay-signature': overrides.signature ?? signature,
    },
  }
}

describe('Grok subscription relay boundary', () => {
  it.each(['grok-4.6', 'grok-4.7'])('builds Grok Build headless headers for %s', model => {
    expect(buildGrokAgentHeaders('oauth-access-token', model)).toMatchObject({
      authorization: 'Bearer oauth-access-token',
      'x-xai-token-auth': 'xai-grok-cli',
      'x-grok-model-override': model,
      'x-grok-client-identifier': 'grok-shell',
      'x-grok-client-version': '1.0.40',
      'x-grok-client-mode': 'headless',
      'user-agent': 'grok-shell/1.0.40',
    })
  })

  it('accepts only correctly signed allowlisted requests', () => {
    expect(verifyRelayRequest(signedRequest())).toMatchObject({ ok: true, userId: 'owner-id' })
    expect(verifyRelayRequest(signedRequest({ userId: 'test-user-id' })))
      .toMatchObject({ ok: true, userId: 'test-user-id' })
    expect(verifyRelayRequest(signedRequest({ userId: 'other-user' })))
      .toMatchObject({ ok: false, status: 403, error: 'not_allowlisted' })
    expect(verifyRelayRequest(signedRequest({ signature: '0'.repeat(64) })))
      .toMatchObject({ ok: false, status: 401, error: 'invalid_signature' })
  })

  it('rejects stale and replayed requests', () => {
    const stale = signedRequest()
    expect(verifyRelayRequest({ ...stale, now: Date.now() + 61_000 }))
      .toMatchObject({ ok: false, status: 401, error: 'stale_signature' })

    const replayed = signedRequest()
    expect(verifyRelayRequest(replayed)).toMatchObject({ ok: true })
    expect(verifyRelayRequest(replayed))
      .toMatchObject({ ok: false, status: 409, error: 'replayed_request' })
  })

  it('normalizes official Grok billing percentages without exposing billing details', () => {
    expect(normalizeGrokUsage({
      subscriptionTier: 'SuperGrok Heavy',
      config: {
        creditUsagePercent: 37.5,
        currentPeriod: {
          type: 'monthly',
          start: '2026-08-01T00:00:00.000Z',
          end: '2026-09-01T00:00:00.000Z',
        },
        privateBillingField: 'not-for-clients',
      },
    })).toEqual({
      available: true,
      planType: 'SuperGrok Heavy',
      usage: {
        usedPercent: 37.5,
        remainingPercent: 62.5,
        windowDurationMins: 44_640,
        resetsAt: 1_788_220_800,
        periodType: 'monthly',
      },
    })
  })
  const start = new Date(Date.now() - 3600000).toISOString()
  const end = new Date(Date.parse(start) + 7 * 86400000).toISOString()
  const weekly = {
    isUnifiedBillingUser: true,
    currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY', start, end },
    billingPeriodStart: start,
    billingPeriodEnd: end,
    prepaidBalance: { val: 0 },
    onDemandCap: { val: 0 },
    onDemandUsed: { val: 0 },
  }

  it('reads the omitted zero percentage only for a complete unified week', () => {
    expect(normalizeGrokUsage({ config: weekly }).usage).toEqual({
      usedPercent: 0, remainingPercent: 100, windowDurationMins: 10080,
      resetsAt: Math.round(Date.parse(end) / 1000), periodType: weekly.currentPeriod.type,
    })
    for (const used of [0, 12.5, 100]) {
      expect(normalizeGrokUsage({ config: { ...weekly, creditUsagePercent: used } }).usage)
        .toMatchObject({ usedPercent: used, remainingPercent: 100 - used })
    }
  })

  it.each([
    { ...weekly, creditUsagePercent: null },
    { ...weekly, onDemandCap: undefined },
    { ...weekly, onDemandUsed: { val: 2 } },
    { ...weekly, prepaidBalance: {} },
    { ...weekly, creditUsagePercent: 'invalid' },
    { ...weekly, isUnifiedBillingUser: false },
    { ...weekly, currentPeriod: { ...weekly.currentPeriod, type: 'MONTHLY' } },
    { ...weekly, billingPeriodEnd: start },
    { ...weekly, productUsage: [{ usagePercent: 2 }] },
    { ...weekly, used: { val: 1 } },
    { ...weekly, currentPeriod: { ...weekly.currentPeriod, start: end } },
    {},
  ])('keeps incomplete or contradictory usage unknown %#', (config) => {
    expect(normalizeGrokUsage({ config }).usage).toBeNull()
  })
})
