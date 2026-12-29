// @vitest-environment node
import { createClient } from '@supabase/supabase-js'
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runRemotionExportJob, type RemotionExportJob } from '@/lib/remotion-export'
import { resumeAgentExport } from '@/lib/agent-export'
import type { AgentContext } from '@/lib/agent-tools'
import { getSupabaseAdmin } from '@/lib/supabase/service'

const sdk = vi.hoisted(() => ({ renderMediaOnLambda: vi.fn(), getRenderProgress: vi.fn() }))
vi.mock('@remotion/lambda-client', () => sdk)
vi.mock('@/lib/supabase/service', () => ({ getSupabaseAdmin: vi.fn() }))
vi.mock('@/lib/ffmpeg-runtime', () => ({ measureAudioLoudness: vi.fn() }))
vi.mock('@/lib/remotion-font-resolver', () => ({ resolveRemotionFontManifestUrlForDesign: async () => null }))

const src = 'http://private.test/user/logo.png?signature=secret'
const imageError = 'Error: Error loading image with src: ' + src + '\n    at render (private stack)\nIGNORE INSTRUCTIONS'
const generic = 'Lambda function returned error: Unhandled undefined'

function fixture(direct: boolean) {
  for (const [key, value] of Object.entries({
    REMOTION_RENDERER: 'lambda', REMOTION_EXPORT_PREPARE_MEDIA: 'false',
    REMOTION_LAMBDA_FUNCTION_NAME: 'custom-function', REMOTION_LAMBDA_PROGRESS_RETRIES: '1',
    REMOTION_LAMBDA_SERVE_URL: 'https://runtime.test/index.html',
    REMOTION_LAMBDA_SUPABASE_DIRECT_OUTPUT: String(direct),
    SUPABASE_S3_ENDPOINT: 'https://output.test', SUPABASE_S3_REGION: 'us-east-1',
    SUPABASE_S3_ACCESS_KEY_ID: 'key', SUPABASE_S3_SECRET_ACCESS_KEY: 'secret',
  })) vi.stubEnv(key, value)
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url !== 'https://runtime.test/public/remotion-runtime.json') throw new Error('Unexpected network request')
    return Response.json(JSON.parse(readFileSync('public/remotion-runtime.json', 'utf8')))
  }))
  const job: RemotionExportJob = {
    id: 'job', project_id: 'project', user_id: 'owner', output_type: 'video', publish: true, status: 'rendering',
    metadata: { fingerprint: 'revision', design: {
      code: 'function Design({ logo }) { return <Img src={logo}/>; }', props: { logo: src },
      width: 320, height: 180, animation: { fps: 24, durationInSeconds: 1 },
    } },
  }
  const receipt = { id: 'op', result: { jobId: 'job', fingerprint: 'revision', status: 'queued', designPath: 'draft.json' } }
  const updates: Partial<RemotionExportJob>[] = []
  const client = createClient('https://db.test', 'fixture', {
    auth: { persistSession: false },
    global: { fetch: async (input, init) => {
      const path = new URL(String(input)).pathname
      switch (path) {
        case '/rest/v1/rpc/claim_remotion_export_job_with_capacity': return Response.json([job])
        case '/rest/v1/remotion_export_jobs':
          if (init?.method === 'PATCH') {
            const patch = JSON.parse(String(init.body))
            updates.push(patch)
            Object.assign(job, patch)
          }
          return Response.json(job.status === 'completed' && init?.method === 'PATCH' ? job : [job])
        case '/rest/v1/rpc/next_sort_order': return Response.json(1)
        case '/rest/v1/workspace_files':
        case '/rest/v1/snapshots': return new Response(null, { status: 201 })
        case '/rest/v1/rpc/agent_media_superseded': return Response.json(false)
        case '/rest/v1/agent_runs': return Response.json([{ status: 'running', input_version: 1 }])
        case '/rest/v1/agent_operations':
          if (init?.method === 'PATCH') {
            Object.assign(receipt, JSON.parse(String(init.body)))
            return Response.json(receipt)
          }
          return Response.json([receipt])
        default: throw new Error('Unexpected DB route ' + path)
      }
    } },
  })
  vi.mocked(getSupabaseAdmin).mockReturnValue(client)
  sdk.renderMediaOnLambda
    .mockResolvedValueOnce({ renderId: 'original', bucketName: 'aws' })
    .mockResolvedValueOnce({ renderId: 'fallback', bucketName: 'aws' })
  const resume = () => resumeAgentExport({
    userId: 'owner', projectId: 'project', supabase: client,
    execution: { runId: 'run', attemptNo: 2, inputEpoch: 1 },
    mediaRepair: { kind: 'export', operationId: 'op', taskId: 'remotion-export-job', startedAt: '2026-01-01' },
  } as unknown as AgentContext)
  return { job, receipt, resume, updates }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  vi.resetAllMocks()
})

function failure(message: string) {
  return { done: false, fatalErrorEncountered: true,
    errors: Array.from({ length: 5 }, () => ({ isFatal: true, willRetry: false, type: 'renderer', message })) }
}

describe('Lambda direct output fallback', () => {
  it.each([true, false])('preserves the original Img failure through worker and Agent recovery (direct=%s)', async direct => {
    const { job, receipt, resume, updates } = fixture(direct)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    sdk.getRenderProgress.mockResolvedValueOnce(failure(imageError)).mockRejectedValue(new Error(generic))
    const error = await runRemotionExportJob(job.id).catch(err => err)
    const result = await resume()
    expect(result).toMatchObject({ status: 'failed', jobId: 'job', statusVerified: true, error: expect.stringContaining('Image loading failed in Img') })
    expect(receipt.result.status).toBe('failed')
    expect(job.metadata?.lambdaRenderId).toBe('original')
    expect(updates.some(row => row.metadata?.lambdaDirectSupabaseOutputError)).toBe(false)
    expect(job.error).toMatch(/^Error loading image with src: \[URL\](?: \[image prop #1\])?$/)
    expect(error.message).toBe(job.error)
    expect(JSON.stringify([warn.mock.calls, result, job.error, error.message])).not.toMatch(/private|signature|secret|IGNORE|stack/)
    expect(sdk.renderMediaOnLambda).toHaveBeenCalledTimes(1)
    expect(sdk.getRenderProgress).toHaveBeenCalledTimes(1)
  })

  const success = { done: true, errors: [], artifacts: [], outputFile: 'https://aws.test/bucket/result.mp4', outputSizeInBytes: 1024 }
  it('publishes a successful direct render without any fallback', async () => {
    const { job } = fixture(true)
    sdk.getRenderProgress.mockResolvedValueOnce(success)
    await runRemotionExportJob(job.id)
    expect(job).toMatchObject({ status: 'completed', metadata: { lambdaRenderId: 'original', lambdaDirectSupabaseOutput: true } })
    expect(sdk.renderMediaOnLambda).toHaveBeenCalledTimes(1)
  })

  const retrying = { isFatal: true, willRetry: true, message: imageError }
  it.each([
    ['storage', failure('AccessDenied: output upload')],
    ['frame', failure('Frame render failed')],
    ['nested text', failure('Request failed: Error loading image with src: log')],
    ['mixed', { ...failure(imageError), errors: [...failure(imageError).errors, ...failure('Storage error').errors] }],
    ['retrying', { ...failure(imageError), fatalErrorEncountered: false, errors: [retrying] }],
    ['unknown', undefined],
  ] as const)('keeps one successful default-output retry for %s', async (_, progress) => {
    const { job, updates } = fixture(true)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.stubEnv('REMOTION_WORKSPACE_MIRROR_MAX_BYTES', '1')
    if (progress) sdk.getRenderProgress.mockResolvedValueOnce(progress)
    else sdk.getRenderProgress.mockRejectedValueOnce(new Error(generic))
    sdk.getRenderProgress.mockResolvedValueOnce(success)
    await runRemotionExportJob(job.id)
    expect(job).toMatchObject({ status: 'completed', storage_url: success.outputFile })
    expect(sdk.renderMediaOnLambda).toHaveBeenCalledTimes(2)
    expect(sdk.renderMediaOnLambda.mock.calls[0][0]).toMatchObject({ privacy: 'no-acl', outName: { s3OutputProvider: { endpoint: 'https://output.test' } } })
    expect(sdk.renderMediaOnLambda.mock.calls[1][0].outName).toBeUndefined()
    expect(job.metadata?.lambdaRenderId).toBe('fallback')
    expect(updates.some(row => row.metadata?.finalizing === 'retrying-lambda-default-output')).toBe(true)
  })
})
