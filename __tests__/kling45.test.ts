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
  vi.stubGlobal('fetch',fetchMock)
  state.read.mockImplementation(filters=>({data:filters.user_id==='me' && filters.model_id===model && filters.task_id===task ? draft():null}))
  state.rpc.mockResolvedValue({data:{created:true}})
  state.quote.mockResolvedValue({credits:49})
  fetchMock.mockImplementation(async()=>Response.json({request_id:'job',status_url:'https://queue.fal.run/kling/v4.5-preview/requests/job/status'}))
})
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals()})

it.each(['text','start','end','pair'])('routes %s without implicit references', async mode=>{
  const image = 'data:image/png;base64,'+(await sharp({create:{width:640,height:360,channels:3,background:'red'}}).png().toBuffer()).toString('base64')
  const images = mode==='text'?[]:mode==='pair'?[image,image]:[image]
  const result = await createVideo({...request, images, endFrameOnly:mode==='end'})
  expect(result.success).toBe(true)
  expect(result.providerModel).toBe(resolveVideoProviderModel({model,imageReferenceCount:images.length}))
  const body=JSON.parse(fetchMock.mock.calls[0][1].body)
  expect(Boolean(body.start_image_url)).toBe(['pair','start'].includes(mode))
  expect(Boolean(body.end_image_url)).toBe(['pair','end'].includes(mode))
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
  expect(reserve).toHaveBeenCalledWith({model,durationSec:5,resolution:'1080p',imageCount:0})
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
