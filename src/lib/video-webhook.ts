import { createHmac, timingSafeEqual } from 'crypto'

/**
 * Provider completion callbacks, used only as a wake-up: the handler re-reads
 * the task through the provider table and the status engine, so a lost,
 * duplicated or forged callback changes nothing that polling would not.
 *
 * Off unless all three are set:
 * - VIDEO_WEBHOOK_SECRET   signs the callback URL
 * - VIDEO_WEBHOOK_ORIGIN   public https origin the provider can reach; a
 *   Vercel preview deployment without it calls back to itself
 * - VIDEO_WEBHOOK_PROVIDERS comma list of providers to attach, e.g. "evolink,fal"
 */

export type VideoWebhookProvider = 'evolink' | 'fal'

function sign(secret: string, taskPrefix: string): string {
  return createHmac('sha256', secret).update(`video-webhook:${taskPrefix}`).digest('hex').slice(0, 32)
}

/**
 * Callback URL for a task whose Makaron id will be `taskPrefix` + the
 * provider's own id, or undefined when callbacks are off for this provider.
 */
export function videoWebhookUrl(provider: VideoWebhookProvider, taskPrefix: string): string | undefined {
  const secret = process.env.VIDEO_WEBHOOK_SECRET?.trim()
  const preview = process.env.VERCEL_ENV === 'preview'
  const origin = process.env.VIDEO_WEBHOOK_ORIGIN?.trim() || (preview && process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : undefined)
  const enabled = (process.env.VIDEO_WEBHOOK_PROVIDERS ?? '').split(',').map(p => p.trim()).includes(provider)
  if (!secret || !origin || !enabled) return undefined
  let base: URL
  try { base = new URL('/api/video-webhook', origin) } catch { return undefined }
  // Local origins cannot receive provider callbacks.
  if (base.protocol !== 'https:' || /^(localhost|127\.|\[::1\])/.test(base.hostname)) return undefined
  base.searchParams.set('prefix', taskPrefix)
  base.searchParams.set('sig', sign(secret, taskPrefix))
  // Preview deployments sit behind Vercel's access protection.
  const bypass = preview ? process.env.VERCEL_AUTOMATION_BYPASS_SECRET?.trim() : undefined
  if (bypass) base.searchParams.set('x-vercel-protection-bypass', bypass)
  return base.toString()
}

export function verifyVideoWebhook(taskPrefix: string, signature: string): boolean {
  const secret = process.env.VIDEO_WEBHOOK_SECRET?.trim()
  if (!secret || !signature) return false
  const expected = Buffer.from(sign(secret, taskPrefix))
  const given = Buffer.from(signature)
  return expected.length === given.length && timingSafeEqual(expected, given)
}

/** The provider's own task id from a callback body (fal, EvoLink and Ark shapes). */
export function webhookProviderTaskId(body: unknown): string | undefined {
  if (!body || typeof body !== 'object') return undefined
  const record = body as Record<string, unknown>
  const data = record.data && typeof record.data === 'object' ? record.data as Record<string, unknown> : {}
  for (const value of [record.request_id, record.id, record.task_id, data.id, data.task_id]) {
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return undefined
}
