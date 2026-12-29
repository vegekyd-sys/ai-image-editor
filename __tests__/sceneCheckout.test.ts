import { beforeEach, expect, it, vi } from 'vitest'
import { sceneCheckout, sceneOffers, startSceneCheckout } from '@/lib/billing/scene-checkout'

const mocks = vi.hoisted(() => ({
  subscription: vi.fn(), customer: vi.fn(), session: vi.fn(), manage: vi.fn(), user: vi.fn(),
}))
vi.mock('@/lib/supabase/service', () => ({
  getSupabaseAdmin: () => ({
    auth: { admin: { getUserById: mocks.user } },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: mocks.subscription }) }) }),
  }),
}))
vi.mock('@/lib/billing/stripe', () => ({
  getStripe: () => ({
    checkout: { sessions: { create: mocks.session } },
    billingPortal: { sessions: { create: mocks.manage } },
  }),
}))
vi.mock('@/lib/billing/subscription', () => ({ getOrCreateStripeCustomer: mocks.customer }))
vi.mock('@/lib/billing/plans', () => ({
  SUBSCRIPTION_PLANS: [
    { id: 'basic', name: 'Basic', monthlyCredits: 1200, monthlyPrice: 990, monthlyPriceId: 'server-price' },
    { id: 'unavailable', name: 'Unavailable' },
  ],
}))

beforeEach(() => {
  vi.resetAllMocks()
  mocks.user.mockResolvedValue({ data: { user: { email: 'test@example.test', email_confirmed_at: 'verified' } } })
  mocks.subscription.mockResolvedValue({ data: null, error: null })
  mocks.customer.mockResolvedValue('shared-customer')
  mocks.session.mockResolvedValue({ url: 'https://checkout.stripe.com/example' })
  mocks.manage.mockResolvedValue({ url: 'https://billing.stripe.com/example' })
})

it('only offers active prices, binds the same customer and uses the existing Stripe webhook keys', async () => {
  const catalog = sceneOffers()
  expect(catalog.plans).toHaveLength(1)
  const tier = catalog.tiers[0]
  await startSceneCheckout('owner', { kind: 'topup', id: tier.id })
  expect(mocks.customer).toHaveBeenCalledWith('owner', 'test@example.test')
  expect(mocks.session.mock.calls[0][0]).toMatchObject({
    mode: 'payment', customer: 'shared-customer', cancel_url: 'https://scenes-ai.com/billing',
    metadata: { user_id: 'owner', tier: tier.id, product: 'scene', credits: String(tier.credits) },
    line_items: [{ price_data: { unit_amount: tier.price, currency: 'usd' }, quantity: 1 }],
  })
  await startSceneCheckout('owner', { kind: 'subscription', id: 'basic', interval: 'month' })
  const metadata = { user_id: 'owner', product: 'scene', interval: 'month', plan_id: 'basic' }
  expect(mocks.session.mock.calls[1][0]).toMatchObject({
    mode: 'subscription', customer: 'shared-customer', metadata, subscription_data: { metadata },
    line_items: [{ price: 'server-price', quantity: 1 }],
  })
})

it('never creates a competing subscription when a subscriber exists or the lookup fails', async () => {
  const choice = { kind: 'subscription', id: 'basic', interval: 'month' } as const
  mocks.subscription.mockResolvedValueOnce({ error: new Error('offline') })
  await expect(startSceneCheckout('owner', choice)).rejects.toThrow('offline')
  mocks.subscription.mockResolvedValue({ data: { status: 'active', provider: 'apple' } })
  expect(await startSceneCheckout('owner', choice)).toBeNull()
  expect(await startSceneCheckout('owner', { kind: 'manage' })).toBeNull()
  mocks.subscription.mockResolvedValue({ data: { status: 'active', provider: 'stripe', stripe_customer_id: 'customer-1' } })
  expect(await startSceneCheckout('owner', choice)).toBeNull()
  await startSceneCheckout('owner', { kind: 'manage' })
  expect(mocks.manage).toHaveBeenCalledWith({ customer: 'customer-1', return_url: 'https://scenes-ai.com/billing' })
  expect(mocks.session).not.toHaveBeenCalled()
})

it('refuses forged amounts, open redirects, unverified users and missing prices', async () => {
  for (const extra of [{ price: 0 }, { credits: 10000 }, { success_url: 'https://other.example' }]) {
    expect(sceneCheckout.safeParse({ kind: 'topup', id: 'starter', ...extra }).success).toBe(false)
  }
  expect(await startSceneCheckout('owner', { kind: 'subscription', id: 'basic', interval: 'year' })).toBeNull()
  expect(await startSceneCheckout('owner', { kind: 'topup', id: 'bad' })).toBeNull()
  mocks.user.mockResolvedValue({ data: { user: { email: 'test@example.test' } } })
  await expect(startSceneCheckout('owner', { kind: 'topup', id: 'starter' })).rejects.toThrow()
  expect(mocks.session).not.toHaveBeenCalled()
})
