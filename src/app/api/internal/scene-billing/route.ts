import { timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { getSupabaseAdmin } from '@/lib/supabase/service'
import { isBillingEnabled } from '@/lib/billing/credits'
import { initializeSignupCredits } from '@/lib/billing/signup-credits'
import { priceSceneEvent, sceneEvent, sceneRates } from '@/lib/billing/scene-pricing'
import { sceneCheckout, sceneOffers, startSceneCheckout } from '@/lib/billing/scene-checkout'

const owner = { user_id: z.uuid() }
const command = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('identify'), key_hash: z.string().regex(/^[0-9a-f]{64}$/) }),
  z.strictObject({ action: z.literal('activate'), ...owner }),
  z.strictObject({ action: z.literal('balance'), ...owner }),
  z.strictObject({ action: z.literal('settle'), ...owner, event: sceneEvent }),
  z.strictObject({ action: z.literal('history'), ...owner, offset: z.int().min(0).max(1e7),
    filter: z.enum(['all', 'scene', 'upload', 'search', 'agent', 'makaron', 'purchases']) }),
  z.strictObject({ action: z.literal('checkout'), ...owner, offer: sceneCheckout }),
])

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })
}

async function publicSubscription(userId: string) {
  // Do not show a new subscription offer when the existing plan cannot be read.
  const { data: sub, error } = await getSupabaseAdmin().from('subscriptions')
    .select('plan_id,billing_interval,provider,status,current_period_end,cancel_at_period_end')
    .eq('user_id', userId).maybeSingle()
  if (error) throw error
  return sub && sub.status !== 'canceled'
    ? { plan: sub.plan_id, interval: sub.billing_interval, provider: sub.provider ?? 'stripe', status: sub.status,
        end: sub.current_period_end, cancel_at_end: sub.cancel_at_period_end ?? false } : null
}

async function wallet(userId: string) {
  const admin = getSupabaseAdmin()
  const { data, error } = await admin.from('credit_balances')
    .select('balance,trial_balance,trial_expires_at').eq('user_id', userId).maybeSingle()
  if (error) throw error
  const expired = data?.trial_expires_at && Date.parse(data.trial_expires_at) <= Date.now()
  const balance = Math.max(0, (data?.balance ?? 0) - (expired ? data.trial_balance : 0))
  const trial = expired ? 0 : Math.min(balance, data?.trial_balance ?? 0)
  return { balance, enabled: await isBillingEnabled(), rates: sceneRates,
    ...(trial > 0 ? { trial, trial_expires_at: data?.trial_expires_at } : {}) }
}

// Only the trusted Scene service may supply an owner. Never forward a browser
// bearer/cookie, an arbitrary URL, raw keys, prompts, filenames or media here.
export async function POST(req: Request) {
  const secret = process.env.SCENE_BILLING_SECRET?.trim()
  const sent = Buffer.from(req.headers.get('authorization') ?? '')
  const expected = Buffer.from('Bearer ' + secret)
  if (!secret || secret.length < 32 || sent.length !== expected.length || !timingSafeEqual(sent, expected)) {
    return json({ error: 'unauthorized' }, 401)
  }
  const parsed = command.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return json({ error: 'invalid_request' }, 422)
  const input = parsed.data
  try {
    const admin = getSupabaseAdmin()
    if (input.action === 'identify') {
      const { data, error } = await admin.from('api_keys').select('id,user_id')
        .eq('key_hash', input.key_hash).eq('is_active', true).maybeSingle()
      if (error) throw error
      if (!data) return json({ error: 'invalid_key' }, 401)
      await admin.from('api_keys').update({ last_used_at: new Date().toISOString() }).eq('id', data.id)
      return json({ user_id: data.user_id, key_id: data.id })
    }
    const user = input.user_id
    if (input.action === 'balance') return json(await wallet(user))
    if (input.action === 'activate') {
      const { data: profile, error } = await admin.from('user_profiles').select('activated').eq('id', user).maybeSingle()
      if (error) throw error
      if (!profile?.activated) {
        const result = await admin.auth.admin.getUserById(user)
        const verified = result.data?.user
        if (result.error || !verified?.email_confirmed_at) return json({ error: 'unverified' }, 403)
        // A single atomic welcome grant across both apps, including concurrent sign-ins.
        await initializeSignupCredits({ admin, userId: user, isIOSApp: false })
        const saved = await admin.from('user_profiles').upsert({
          id: user, activated: true,
          invite_code_used: verified.app_metadata?.provider === 'google' ? 'GOOGLE_OAUTH' : 'EMAIL_OTP',
        }, { onConflict: 'id' })
        if (saved.error) throw saved.error
      }
      return json({ activated: true })
    }
    if (input.action === 'settle') {
      const e = input.event
      if (!await isBillingEnabled()) return json({ charged: 0, enabled: false })
      const price = await priceSceneEvent(e)
      const { data, error } = await admin.rpc('settle_scene_usage', {
        p_user_id: user, p_run_id: e.run_id, p_operation: e.operation, p_project: e.project_id,
        p_units: price.units, p_models: price.models, p_details: price.details, p_key_id: e.key_id ?? null,
      })
      if (error?.code === 'P0001' && error.message.includes('insufficient_credits')) {
        return json({ error: 'insufficient_credits' }, 402)
      }
      if (error || data == null) throw error
      return json(data)
    }
    if (input.action === 'checkout') {
      if (input.offer.kind !== 'manage' && !await isBillingEnabled()) return json({ error: 'offer_unavailable' }, 409)
      const url = await startSceneCheckout(user, input.offer)
      return url ? json({ url }) : json({ error: 'offer_unavailable' }, 409)
    }
    const pageSize = 30
    if (input.filter === 'purchases') {
      const [summary, sub, page] = await Promise.all([
        wallet(user), publicSubscription(user),
        admin.from('credit_purchases').select('source,credits,amount_usd,created_at,provider')
          .eq('user_id', user).eq('status', 'completed')
          .in('source', ['topup', 'subscription', 'subscription_annual'])
          .order('created_at', { ascending: false }).order('id', { ascending: false })
          .range(input.offset, input.offset + pageSize),
      ])
      if (page.error) throw page.error
      return json({
        ...summary, ...sceneOffers(), subscription: sub,
        purchases: page.data.slice(0, pageSize),
        next: page.data.length > pageSize ? input.offset + pageSize : null,
      })
    }
    let query = admin.from('usage_logs')
      .select('run_id,tool_name,model_used,credits_charged,input_tokens,output_tokens,source,created_at')
      .eq('user_id', user)
    if (input.filter === 'makaron') query = query.or('source.is.null,source.neq.scene')
    else if (input.filter !== 'all') {
      query = query.eq('source', 'scene')
      if (input.filter !== 'scene') query = query.eq('tool_name', 'scene_' + input.filter)
    }
    const [summary, sub, page] = await Promise.all([
      wallet(user), publicSubscription(user),
      query.order('created_at', { ascending: false }).order('id', { ascending: false })
        .range(input.offset, input.offset + pageSize),
    ])
    if (page.error) throw page.error
    const rows = page.data.slice(0, pageSize)
    const ids = rows.filter(row => row.source === 'scene').map(row => row.run_id)
    const details = new Map<string, unknown>()
    if (ids.length) {
      const receipts = await admin.from('scene_credit_receipts')
        .select('run_id,scene_project_id,details').eq('user_id', user).in('run_id', ids)
      if (receipts.error) throw receipts.error
      for (const r of receipts.data) details.set(r.run_id, { ...r.details, project_id: r.scene_project_id })
    }
    return json({
      ...summary, ...sceneOffers(), subscription: sub,
      usage: rows.map(row => ({ ...row, details: row.source === 'scene' ? details.get(row.run_id) : undefined })),
      next: page.data.length > pageSize ? input.offset + pageSize : null,
    })
  } catch {
    return json({ error: 'billing_unavailable' }, 503)
  }
}
