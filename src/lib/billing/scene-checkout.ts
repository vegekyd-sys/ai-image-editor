import { z } from 'zod'
import { CREDIT_TIERS } from './tiers'
import { SUBSCRIPTION_PLANS } from './plans'
import { getStripe } from './stripe'
import { getOrCreateStripeCustomer } from './subscription'
import { getSupabaseAdmin } from '@/lib/supabase/service'

export const sceneCheckout = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('topup'), id: z.string().min(1).max(32) }),
  z.strictObject({ kind: z.literal('subscription'), id: z.string().min(1).max(32), interval: z.enum(['month', 'year']) }),
  z.strictObject({ kind: z.literal('manage') }),
])

export function sceneOffers() {
  return {
    tiers: CREDIT_TIERS.map(({ id, price, credits }) => ({ id, price, credits })),
    plans: SUBSCRIPTION_PLANS.map(p => ({
      id: p.id, name: p.name, credits: p.monthlyCredits,
      month: p.monthlyPriceId ? p.monthlyPrice : null,
      year: p.annualPriceId ? p.annualPrice : null,
    })).filter(p => p.month || p.year),
  }
}

// Reuse the Stripe customer, webhook metadata and plan IDs. Never accept a
// customer, amount, product description or redirect URL from Scene's browser.
export async function startSceneCheckout(userId: string, offer: z.infer<typeof sceneCheckout>) {
  const { data, error } = await getSupabaseAdmin().auth.admin.getUserById(userId)
  const user = data?.user
  if (error || !user?.email || !user.email_confirmed_at) throw new Error('Invalid user')
  const stripe = getStripe()
  const back = 'https://scenes-ai.com/billing'
  // A transient read failure must never turn into a second paid subscription.
  const { data: subscription, error: subError } = await getSupabaseAdmin().from('subscriptions')
    .select('provider,status,stripe_customer_id').eq('user_id', userId).maybeSingle()
  if (subError) throw subError
  if (offer.kind === 'manage') {
    if (!subscription || (subscription.provider ?? 'stripe') !== 'stripe' || !subscription.stripe_customer_id) return null
    return (await stripe.billingPortal.sessions.create({
      customer: subscription.stripe_customer_id, return_url: back,
    })).url
  }
  const common = {
    success_url: back + '?checkout=complete', cancel_url: back,
    tax_id_collection: { enabled: true },
    customer_update: { name: 'auto', address: 'auto' } as const,
  }
  if (offer.kind === 'topup') {
    const tier = CREDIT_TIERS.find(t => t.id === offer.id)
    if (!tier) return null
    const session = await stripe.checkout.sessions.create({
      ...common, mode: 'payment', invoice_creation: { enabled: true },
      customer: await getOrCreateStripeCustomer(userId, user.email),
      metadata: { user_id: userId, tier: tier.id, credits: String(tier.credits), product: 'scene' },
      line_items: [{ price_data: { currency: 'usd', unit_amount: tier.price,
        product_data: { name: 'Scene / Makaron · ' + tier.credits + ' Credits' } }, quantity: 1 }],
    })
    return session.url
  }
  if (subscription && subscription.status !== 'canceled') return null
  const plan = SUBSCRIPTION_PLANS.find(p => p.id === offer.id)
  const price = offer.interval === 'month' ? plan?.monthlyPriceId : plan?.annualPriceId
  if (!plan || !price) return null
  const metadata = { user_id: userId, plan_id: plan.id, interval: offer.interval, product: 'scene' }
  const session = await stripe.checkout.sessions.create({
    ...common, mode: 'subscription',
    customer: await getOrCreateStripeCustomer(userId, user.email),
    metadata, subscription_data: { metadata }, line_items: [{ price, quantity: 1 }],
  })
  return session.url
}
