import { normalizeAudioModelId } from '@/lib/audio-model-capabilities'
import { after, NextRequest, NextResponse } from 'next/server'
import { authenticateRequest } from '@/lib/api-auth'
import { resolveRequestBillingSource } from '@/lib/billing/attribution'
import { startSeed15, getSeed15, waitSeed15 } from '@/lib/seed-audio15-jobs'

export const maxDuration = 300
async function handle(req: NextRequest, start: boolean) {
  const auth = await authenticateRequest(req)
  if ('error' in auth) return auth.error
  try {
    const body = start ? await req.json() : Object.fromEntries(req.nextUrl.searchParams)
    const { projectId, project_id, requestId, request_id, request, ...parameters } = body
    const id = requestId ?? request_id
    const native = request ?? parameters
    const owner = {
      userId: auth.auth.userId,
      projectId: projectId ?? project_id,
      attribution: {
        apiKeyId: auth.auth.apiKeyId,
        source: resolveRequestBillingSource(req, { apiKeyId: auth.auth.apiKeyId }),
      },
    }
    if (!owner.projectId) throw new Error('A project is required.')
    if (!start && !id) {
      const { readAudioWorkspace } = await import('@/lib/audio-workspace')
      return NextResponse.json(await readAudioWorkspace(owner.userId, owner.projectId))
    }
    const result = start
      ? await startSeed15(owner, id, { ...native, model: normalizeAudioModelId(native.model) })
      : await getSeed15(owner, id)
    if (start && result.status === 'processing') after(() => waitSeed15(owner, id, 150_000).then(() => {}))
    return NextResponse.json(result)
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'Seed Audio request failed.' },
      { status: 400 },
    )
  }
}
export const POST = (req: NextRequest) => handle(req, true)
export const GET = (req: NextRequest) => handle(req, false)
