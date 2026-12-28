import { CLASSIC_NANO_MODEL, CLASSIC_PROVIDER, CLASSIC_NANO_ROUTER_MODEL, TIPS_MODEL, getTipsTextProvider } from '@/lib/nano-banana-routing'
import { getOpenAIDirectApiKey, getOpenAIDirectBudget, isOpenAIDirectAvailable, isOpenAIDirectConfigured, refreshOpenAIDirectBudget } from '@/lib/openai-direct'
import { NextResponse } from 'next/server'
import {
  resolveCodexSubscriptionFallbackProvider,
  resolveGPT56AgentProvider,
} from '@/lib/agent-models'
import { assertCodexSubscriptionAuthenticated } from '@/lib/codex-subscription'
import {
  assertOpenRouterGPT56ModelEndpoint,
  REQUIRED_OPENROUTER_MODEL_IDS,
  resolveOpenRouterAgentHealthRequest,
} from '@/lib/openrouter-agent-health'

type ServiceStatus = 'healthy' | 'unhealthy' | 'unavailable'

interface ServiceResult {
  status: ServiceStatus
  latency?: number
  error?: string
}

async function checkWithTimeout(
  name: string,
  fn: () => Promise<void>,
  timeoutMs: number,
): Promise<ServiceResult> {
  const start = Date.now()
  try {
    await Promise.race([
      fn(),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('timeout')), timeoutMs),
      ),
    ])
    return { status: 'healthy', latency: Date.now() - start }
  } catch (e) {
    return {
      status: 'unhealthy',
      latency: Date.now() - start,
      error: e instanceof Error ? e.message : String(e),
    }
  }
}

function unavailable(reason: string): ServiceResult {
  return { status: 'unavailable', error: reason }
}

// --- Individual service checks ---

async function checkSupabaseDB(): Promise<ServiceResult> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!url || !key) return unavailable('SUPABASE env not set')

  return checkWithTimeout('supabase_db', async () => {
    const res = await fetch(`${url}/rest/v1/projects?select=id&limit=1`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
    })
    if (!res.ok && res.status !== 406) throw new Error(`HTTP ${res.status}`)
  }, 3000)
}

async function checkSupabaseAuth(): Promise<ServiceResult> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!url || !key) return unavailable('SUPABASE env not set')

  return checkWithTimeout('supabase_auth', async () => {
    const res = await fetch(`${url}/auth/v1/settings`, {
      headers: { apikey: key },
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
  }, 3000)
}

async function checkSupabaseStorage(): Promise<ServiceResult> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!url || !key) return unavailable('SUPABASE env not set')

  return checkWithTimeout('supabase_storage', async () => {
    const res = await fetch(`${url}/storage/v1/bucket`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
    })
    // 200 or 400 both mean storage is responding
    if (res.status >= 500) throw new Error(`HTTP ${res.status}`)
  }, 3000)
}

async function checkGemini(): Promise<ServiceResult> {
  const key = process.env.GOOGLE_API_KEY
  if (!key) return { status: 'unhealthy', error: 'GOOGLE_API_KEY not set' }

  const models = CLASSIC_PROVIDER === 'google' ? [TIPS_MODEL, CLASSIC_NANO_MODEL] : [TIPS_MODEL]
  return checkWithTimeout('gemini', async () => {
    await Promise.all(models.map(async model => {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}`, {
        headers: { 'x-goog-api-key': key }, cache: 'no-store',
      })
      if (!res.ok) throw new Error(`${model} HTTP ${res.status}`)
      const info = await res.json()
      if (info.name !== `models/${model}` || !info.supportedGenerationMethods?.includes('generateContent')) {
        throw new Error(`${model} unavailable`)
      }
    }))
  }, 5000)
}

// Keep an image outage separate from the Agent's provider health.
async function checkNanoRouter(): Promise<ServiceResult> {
  const models = [
    ...(CLASSIC_PROVIDER === 'openrouter' ? [CLASSIC_NANO_ROUTER_MODEL] : []),
    ...(getTipsTextProvider() === 'openrouter' ? [`google/${TIPS_MODEL}`] : []),
  ]
  if (!models.length) return unavailable('Direct Google routing')
  const key = process.env.OPENROUTER_API_KEY
  if (!key) return { status: 'unhealthy', error: 'OPENROUTER_API_KEY not set' }
  return checkWithTimeout('nano_openrouter', async () => {
    await Promise.all(models.map(async model => {
      const res = await fetch(`https://openrouter.ai/api/v1/models/${model}/endpoints`, {
        headers: { Authorization: `Bearer ${key}` }, cache: 'no-store',
      })
      if (!res.ok) throw new Error(`${model} HTTP ${res.status}`)
      assertOpenRouterGPT56ModelEndpoint(await res.json(), model)
    }))
  }, 5000)
}

async function checkOpenRouter(): Promise<ServiceResult> {
  const request = resolveOpenRouterAgentHealthRequest()
  if (!request) return unavailable('OPENROUTER_API_KEY not set')

  return checkWithTimeout('openrouter', async () => {
    const headers = { Authorization: `Bearer ${request.apiKey}` }
    const [authResponse, ...modelResponses] = await Promise.all([
      fetch(request.authUrl, { headers }),
      ...request.modelUrls.map(url => fetch(url, { headers })),
    ])
    if (!authResponse.ok) throw new Error(`auth HTTP ${authResponse.status}`)
    for (const [index, modelResponse] of modelResponses.entries()) {
      const requiredModelId = REQUIRED_OPENROUTER_MODEL_IDS[index]
      if (!modelResponse.ok) {
        throw new Error(`${requiredModelId} HTTP ${modelResponse.status}`)
      }
      assertOpenRouterGPT56ModelEndpoint(await modelResponse.json(), requiredModelId)
    }
  }, 5000)
}

// These are configuration checks, not proof that a paid generation succeeds.
// Release acceptance must still run actual Spicy edits and fal camera rotation.
function checkImageProviderKey(envVar: 'MIOROUTER_API_KEY' | 'FAL_KEY'): ServiceResult {
  return process.env[envVar]?.trim()
    ? { status: 'healthy', latency: 0 }
    : unavailable(`${envVar} not set`)
}

async function checkKling(): Promise<ServiceResult> {
  const accessKey = process.env.KLING_ACCESS_KEY
  const secretKey = process.env.KLING_SECRET_KEY
  if (!accessKey || !secretKey) return unavailable('KLING credentials not set')
  // Keys present = configured, actual health requires a signed request
  return { status: 'healthy', latency: 0 }
}

async function checkPiAPI(): Promise<ServiceResult> {
  const key = process.env.PIAPI_API_KEY
  if (!key) return unavailable('PIAPI_API_KEY not set')

  return checkWithTimeout('piapi', async () => {
    const res = await fetch('https://api.piapi.ai/api/v1/task/health-check', {
      headers: { 'x-api-key': key },
    })
    // Any response (even 404) means the API is reachable and key is accepted
    if (res.status >= 500) throw new Error(`HTTP ${res.status}`)
  }, 3000)
}

async function checkOpenAIDirect(): Promise<ServiceResult & { budget?: Record<string, unknown> }> {
  const apiKey = getOpenAIDirectApiKey()
  if (!apiKey || !isOpenAIDirectConfigured()) return unavailable('OPENAI_API_KEY not set or OPENAI_DIRECT_ENABLED=false')
  const [result, state] = await Promise.all([
    checkWithTimeout('openai_direct', async () => {
      const res = await fetch('https://api.openai.com/v1/models/gpt-image-2.6-flare', {
        headers: { Authorization: `Bearer ${apiKey}` },
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
    }, 5000),
    refreshOpenAIDirectBudget(),
  ])
  const { budgetUsd, limitUsd } = getOpenAIDirectBudget()
  // Budget detail only; spend amounts are the owner's supplier cost, not user data.
  return {
    ...result,
    budget: state
      ? { month: state.month, spentUsd: Math.round(state.spentUsd * 100) / 100, budgetUsd, limitUsd, exhausted: state.exhausted, routing: isOpenAIDirectAvailable() ? 'openai-first' : 'fallback' }
      : { budgetUsd, routing: 'fallback', ledger: 'unavailable' },
  }
}

async function checkCodexSubscription(): Promise<ServiceResult> {
  const ownerUserId = process.env.CODEX_SUBSCRIPTION_OWNER_USER_ID?.trim()
  if (!ownerUserId) {
    return unavailable('CODEX_SUBSCRIPTION_OWNER_USER_ID not set')
  }
  return checkWithTimeout('codex_subscription', async () => {
    await assertCodexSubscriptionAuthenticated(ownerUserId)
  }, 15_000)
}

async function checkHuggingFace(): Promise<ServiceResult> {
  const token = process.env.HF_TOKEN
  if (!token) return unavailable('HF_TOKEN not set')

  return checkWithTimeout('huggingface', async () => {
    const res = await fetch('https://huggingface.co/api/whoami-v2', {
      headers: { Authorization: `Bearer ${token}` },
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
  }, 3000)
}

// --- Main handler ---

export async function GET() {
  const [
    supabaseDb,
    supabaseAuth,
    supabaseStorage,
    gemini,
    nano_openrouter,
    openrouter,
    miorouterImage,
    falRotation,
    kling,
    piapi,
    codexSubscription,
    huggingface,
    openaiDirect,
  ] = await Promise.all([
    checkSupabaseDB(),
    checkSupabaseAuth(),
    checkSupabaseStorage(),
    checkGemini(),
    checkNanoRouter(),
    checkOpenRouter(),
    checkImageProviderKey('MIOROUTER_API_KEY'),
    checkImageProviderKey('FAL_KEY'),
    checkKling(),
    checkPiAPI(),
    checkCodexSubscription(),
    checkHuggingFace(),
    checkOpenAIDirect(),
  ])

  const services = {
    supabase_db: supabaseDb,
    supabase_auth: supabaseAuth,
    supabase_storage: supabaseStorage,
    gemini,
    nano_openrouter,
    openrouter,
    miorouter_image: miorouterImage,
    fal_rotation: falRotation,
    kling,
    piapi,
    azure_openai: unavailable('Replaced by OpenRouter'),
    codex_subscription: codexSubscription,
    huggingface,
    openai_direct: openaiDirect,
  }

  const entries = Object.values(services)
  const healthy = entries.filter(s => s.status === 'healthy').length
  const unhealthy = entries.filter(s => s.status === 'unhealthy').length
  const unavailableCount = entries.filter(s => s.status === 'unavailable').length

  const selectedGPT56Provider = resolveGPT56AgentProvider(process.env.GPT56_AGENT_PROVIDER)
  const codexFallbackHealth = resolveCodexSubscriptionFallbackProvider() === 'openai'
    ? openaiDirect
    : openrouter
  const selectedAgentHealth = selectedGPT56Provider === 'codex-subscription'
    ? codexSubscription.status === 'healthy' ? codexSubscription : codexFallbackHealth
    : selectedGPT56Provider === 'openai' ? openaiDirect : openrouter
  const coreDown =
    supabaseDb.status === 'unhealthy' ||
    supabaseAuth.status === 'unhealthy' ||
    gemini.status === 'unhealthy' ||
    selectedAgentHealth.status !== 'healthy'

  const overallStatus = coreDown ? 'down' : unhealthy > 0 ? 'degraded' : 'healthy'

  return NextResponse.json({
    status: overallStatus,
    timestamp: new Date().toISOString(),
    services,
    summary: { healthy, unhealthy, unavailable: unavailableCount },
  })
}
