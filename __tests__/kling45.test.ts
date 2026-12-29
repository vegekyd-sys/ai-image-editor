import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import sharp from 'sharp'
import { createVideo, type CreateVideoInput } from '@/lib/skills/create-video'
import { getVideoStatus } from '@/lib/skills/get-video-status'
import { resolveVideoProviderModel, validateVideoModelRequest } from '@/lib/video-model-capabilities'
import { submitMcpVideo } from '@/lib/billing/mcp-video'

const state = vi.hoisted(() => ({ rpc: vi.fn(), read: vi.fn(), write: vi.fn(), quote: vi.fn() }))
vi.mock('@/lib/supabase/service', () => ({ getSupabaseAdmin: () => ({
  rpc: state.rpc,
  from() {
    const filters: Record<string,string> = {}
    const query = {
      select: () => query,
      eq(k:string,v:string) { filters[k] = v; return query },
      update(patch:unknown) { state.write(patch); return query },
      single: () => state.read(filters),
      maybeSingle: () => ({data:null}),
    }
    return query
  },
}) }))
vi.mock('@/lib/billing/credits', () => ({isBillingEnabled: async()=>true, requireCredits:async()=>({ok:true})}))
vi.mock('@/lib/billing/media-pricing', () => ({quoteVideo:state.quote}))
const model = 'kling-4.5'
const task = 'k45-preview-original'
const owner = {userId:'me',apiKeyId:null,toolName:'create_video'}
const reserve = vi.fn()
const request: CreateVideoInput = { userId:'me', videoModel:model, billingRequestId:'test', images:[], duration:5,
  script:'Wave', onBeforeProviderSubmit:reserve }
const promotion: CreateVideoInput = {...request, draftTaskId:task,videoResolution:'1080p'}
const fetchMock = vi.fn()
const draft = () => ({quote:{durationSec:5,priceId:'video:kling-4.5:480p:generate'},status:'completed',
  created_at:new Date().toISOString(),kling_draft:{id:'secret',expires:Date.now()+3600000}})
beforeEach(()=>{
  vi.resetAllMocks()
  vi.stubEnv('FAL_KEY','test')
  vi.stubEnv('EVOLINK_API_KEY','evo-key')
  vi.stubGlobal('fetch',fetchMock)
  state.read.mockImplementation(filters=>({data:filters.user_id==='me' && filters.model_id===model && filters.task_id===task ? draft():null}))
  state.rpc.mockResolvedValue({data:{created:true}})
  state.quote.mockResolvedValue({credits:49})
  fetchMock.mockImplementation(async()=>Response.json({id:'task-unified-123',request_id:'job',status_url:'https://queue.fal.run/kling/v4.5-preview/requests/job/status'}))
})
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals()})

it.each(['text','start','pair'])('routes %s without implicit references', async mode=>{
  const image = 'data:image/png;base64,'+(await sharp({create:{width:640,height:360,channels:3,background:'red'}}).png().toBuffer()).toString('base64')
  const images = mode==='text'?[]:mode==='pair'?[image,image]:[image]
  const result = await createVideo({...request, images, endFrameOnly:mode==='end'})
  expect(result.success).toBe(true)
  expect(result.providerModel).toBe(resolveVideoProviderModel({model,imageReferenceCount:images.length}))
  const body=JSON.parse(fetchMock.mock.calls[0][1].body)
  expect(Boolean(body.image_start)).toBe(['pair','start'].includes(mode))
  expect(Boolean(body.image_end)).toBe(mode==='pair')
  expect(body.quality).toBe('480p')
  expect(result.taskId).toBe('k45-evo-task-unified-123')
  expect(fetchMock.mock.calls[0][0]).toBe('https://api.evolink.ai/v1/videos/generations')
  expect(body.model).toBe(result.providerModel)
  expect(body.aspect_ratio).toBe(mode==='text'?'16:9':undefined)
  expect(reserve).toHaveBeenCalledWith({model,resolution:'480p',durationSec:5,imageCount:images.length})
})
it('saves the private handle before settling, exposing only the earlier expiry',async()=>{
  const expires=Date.now()+3600000
  state.read.mockReturnValue({data:{...draft(),status:'submitted',kling_draft:null}})
  fetchMock.mockResolvedValueOnce(Response.json({status:'COMPLETED'}))
    .mockResolvedValueOnce(Response.json({video:{url:'https://fal.media/v.mp4'},draft_id:'secret',draft_expires_at:expires}))
  const status=await getVideoStatus({taskId:task,userId:'me'})
  expect(status.draftExpiresAt).toBe(expires)
  expect(JSON.stringify(status)).not.toContain('secret')
  expect(state.write).toHaveBeenCalledWith({kling_draft:{id:'secret',expires}})
  expect(state.write.mock.invocationCallOrder[0]).toBeLessThan(state.rpc.mock.invocationCallOrder[0])
})
it('reopens by owner and promotes with only the private handle, billing original seconds',async()=>{
  const result=await createVideo({...promotion,duration:undefined})
  expect(result.providerModel).toBe('kling/v4.5-preview/draft-to-video')
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({draft_id:'secret'})
  expect(reserve).toHaveBeenCalledWith({model,durationSec:5,resolution:'1080p',imageCount:0,draftTaskId:task})
})
it.each(['owner','duration','expired','14days','invalid','wrong-tier','missing-frame'])('blocks %s before charging',async reason=>{
  const input={...promotion}
  if(reason==='owner')input.userId='other'
  if(reason==='duration')input.duration=3
  if(reason==='expired')state.read.mockReturnValue({data:{...draft(),kling_draft:{id:'secret',expires:Date.now()-1}}})
  if(reason==='14days')state.read.mockReturnValue({data:{...draft(),created_at:new Date(Date.now()-14*86400000).toISOString()}})
  if(reason==='invalid')input.draftTaskId=''
  if(reason==='wrong-tier')input.videoResolution='480p'
  if(reason==='missing-frame')Object.assign(input,{draftTaskId:undefined,script:'<<<media_1>>>'})
  expect((await createVideo(input)).success).toBe(false)
  expect(reserve).not.toHaveBeenCalled()
  expect(fetchMock).not.toHaveBeenCalled()
})
it.each([[403,'refunded'],[422,'refunded'],[502,'uncertain']] as const)('records HTTP %s without resubmission',async (status,p_state)=>{
  fetchMock.mockResolvedValueOnce(new Response(null,{status}))
  const result=await submitMcpVideo(request,owner)
  expect(result.retryable).toBe(false)
  expect(fetchMock).toHaveBeenCalledOnce()
  expect(state.rpc).toHaveBeenLastCalledWith('finish_mcp_video_submission',expect.objectContaining({p_state}))
})
it('fails closed on cost ceiling, invalid duration, references and unsupported resolutions',async()=>{
  expect((await submitMcpVideo({...request,maxCredits:48},owner)).success).toBe(false)
  for(const opts of [{outputDuration:2},{outputDuration:3.5},{outputDuration:46},{imageReferenceCount:3},{hasVideoReference:true},{resolution:'720p' as const}])
    expect(validateVideoModelRequest({model,...opts})).toBeTruthy()
  expect(state.rpc).not.toHaveBeenCalled()
  expect(fetchMock).not.toHaveBeenCalled()
})

const evoTask = 'k45-evo-task-unified-123'
const evoRow = () => ({
  ...draft(), quote:{durationSec:5,priceId:'video:kling-4.5-evolink:480p:generate'},
  kling_draft:{ id:'task-unified-123', expires:Date.now()+3600000 },
})

it('persists the EvoLink deadline, polls the original task and promotes without media',async()=>{
  state.read.mockReturnValueOnce({data:{...evoRow(),status:'submitted',kling_draft:null}})
    .mockReturnValue({data:evoRow()})
  const expiry = Date.now()+600000
  fetchMock.mockResolvedValueOnce(Response.json({id:'task-unified-123',model:'kling-v4.5-preview-image-to-video',status:'completed',results:['https://files.evolink.ai/v.mp4'],draft_expires_at:new Date(expiry).toISOString()}))
  const r = await getVideoStatus({taskId:evoTask,userId:'me'})
  expect(fetchMock.mock.calls[0][0]).toBe('https://api.evolink.ai/v1/tasks/task-unified-123')
  expect(r.draftExpiresAt).toBe(expiry)
  expect(state.write).toHaveBeenCalledWith({kling_draft:{id:'task-unified-123',expires:expiry}})
  expect(state.write.mock.invocationCallOrder[0]).toBeLessThan(state.rpc.mock.invocationCallOrder[0])
  const result=await createVideo({...promotion,draftTaskId:evoTask})
  expect(result.provider).toBe('evolink-kling45')
  expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({model:'kling-v4.5-preview-draft-to-video',source_task_id:'task-unified-123'})
  expect(reserve).toHaveBeenCalledWith(expect.objectContaining({draftTaskId:evoTask,resolution:'1080p',durationSec:5}))
})

it.each(['foreign receipt','other channel','7 days','end only','oversized','missing key'])('rejects %s before reservation without fallback',async reason=>{
  const row=evoRow()
  if(reason==='foreign receipt')row.kling_draft.id='other'
  if(reason==='other channel')row.quote.priceId=draft().quote.priceId
  if(reason==='7 days')row.created_at=new Date(Date.now()-7*86400000).toISOString()
  state.read.mockReturnValue({data:row})
  if(reason==='missing key')vi.stubEnv('EVOLINK_API_KEY','')
  const input=reason==='end only'?{...request,endFrameOnly:true}:reason==='oversized'?{...request,script:'字'.repeat(20001)}:{...promotion,draftTaskId:evoTask}
  expect((await createVideo(input)).success).toBe(false)
  expect(reserve).not.toHaveBeenCalled()
  expect(fetchMock).not.toHaveBeenCalled()
})

it('keeps an incomplete EvoLink result unsettled and refunds a confirmed failure',async()=>{
  state.read.mockReturnValue({data:evoRow()})
  fetchMock.mockResolvedValueOnce(Response.json({id:'task-unified-123',model:'kling-v4.5-preview-image-to-video',status:'completed',results:[]}))
    .mockResolvedValueOnce(Response.json({id:'task-unified-123',model:'kling-v4.5-preview-image-to-video',status:'failed',error:{message:'failed'}}))
  expect((await getVideoStatus({taskId:evoTask,userId:'me'})).queryFailed).toBe(true)
  expect(state.rpc).not.toHaveBeenCalled()
  expect((await getVideoStatus({taskId:evoTask,userId:'me'})).status).toBe('failed')
  expect(state.rpc).toHaveBeenCalledWith('settle_mcp_video',expect.objectContaining({p_failed:true,p_task_id:evoTask}))
})

const imageWorkflow = 'reference-to-video'
const endpoint = 'kling/v4.5-preview/reference-to-video'
async function fixture(color: string) {
  const bytes = await sharp({ create: { width: 360, height: 360, channels: 3, background: color } }).png().toBuffer()
  return 'data:image/png;base64,' + bytes.toString('base64')
}

it.each([1, 2, 9])('keeps all %i references in array order and charges fal', async count => {
  const images = await Promise.all(Array.from({ length: count }, (_, i) => fixture('rgb(' + i + ',0,0)')))
  const script = '@Image' + count + ' follows @Image1'
  const result = await createVideo({ ...request, imageWorkflow, images, script, aspectRatio: '9:16' })
  expect(result).toMatchObject({ provider: 'fal-kling45', providerModel: endpoint, taskId: 'k45-preview-job' })
  expect(resolveVideoProviderModel({ model, imageWorkflow, imageReferenceCount: count })).toBe(endpoint)
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
    image_urls: images, prompt: script, duration: 5, resolution: '480p', aspect_ratio: '9:16',
  })
  expect(reserve).toHaveBeenCalledWith(expect.objectContaining({ imageWorkflow, imageCount: count }))
})

it('compacts sparse Agent timeline markers in selection order, including repeated subjects', async () => {
  const images = [await fixture('blue'), '', await fixture('red')]
  await createVideo({ ...request, images, imageWorkflow, script: '<<<media_3>>> then <<<image_1>>> then <<<media_3>>>' })
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
    image_urls: [images[0], images[2]], prompt: '@Image2 then @Image1 then @Image2',
  })
})

it('rejects bad indices, invalid counts and draft mixing before billing', async () => {
  for (const opts of [{images:[]}, {images:Array(10).fill('x')}, {script:'@Image0'}, {script:'@Image1 and <<<media_1>>>'}, {script:'@Image2'}, promotion]) {
    expect((await createVideo({ ...request, images:['x'], imageWorkflow, ...opts })).success).toBe(false)
  }
  expect(reserve).not.toHaveBeenCalled()
  expect(fetchMock).not.toHaveBeenCalled()
})

it.each([[422, 'refunded'], [502, 'uncertain']] as const)('never retries fal HTTP %i via EvoLink', async (status, p_state) => {
  fetchMock.mockResolvedValueOnce(new Response(null, { status }))
  await submitMcpVideo({ ...request, images:[await fixture('green')], imageWorkflow }, owner)
  expect(fetchMock).toHaveBeenCalledOnce()
  expect(fetchMock.mock.calls[0][0]).toBe('https://queue.fal.run/' + endpoint)
  expect(state.rpc).toHaveBeenLastCalledWith('finish_mcp_video_submission', expect.objectContaining({ p_state }))
})

it('settles a confirmed fal failure but not a transport error', async () => {
  fetchMock.mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce(Response.json({status:'FAILED'}))
  expect((await getVideoStatus({taskId:task,userId:'me'})).queryFailed).toBe(true)
  expect(state.rpc).not.toHaveBeenCalled()
  expect((await getVideoStatus({taskId:task,userId:'me'})).status).toBe('failed')
  expect(state.rpc).toHaveBeenCalledWith('settle_mcp_video', expect.objectContaining({p_failed:true,p_task_id:task}))
})

it('identifies HD endpoints from the original draft provider', () => {
  expect(resolveVideoProviderModel({ model, draftTaskId: task })).toBe('kling/v4.5-preview/draft-to-video')
  expect(resolveVideoProviderModel({ model, draftTaskId: evoTask })).toBe('kling-v4.5-preview-draft-to-video')
})

it('applies the fal character budget to non-ASCII reference prompts', async () => {
  const input: CreateVideoInput = { ...request, images: [await fixture('blue')], imageWorkflow, script: '字'.repeat(22000) }
  expect((await createVideo(input)).success).toBe(true)
  expect((await createVideo({ ...input, script: input.script + '字' })).success).toBe(false)
  expect(reserve).toHaveBeenCalledOnce()
})
