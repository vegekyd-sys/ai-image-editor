// @vitest-environment node
import {beforeEach,expect,it,vi} from 'vitest'
const state=vi.hoisted(()=>({row:null as any,create:vi.fn(),status:vi.fn(),google:vi.fn(),assemble:vi.fn()}))
vi.mock('@/lib/supabase/service',()=>({getSupabaseAdmin:()=>({from:()=>{
 const q:any={select:()=>q,eq:()=>q,or:()=>q,maybeSingle:async()=>({data:state.row,error:null}),insert:async(x:any)=>{state.row={...x};return{error:null}},update:(x:any)=>{Object.assign(state.row,x);return q}};return q
},storage:{from:()=>({upload:async()=>({error:null}),getPublicUrl:(p:string)=>({data:{publicUrl:'https://cdn.makaron.app/'+p}})})}})}))
vi.mock('@/lib/provider-image-preflight',()=>({readProviderImage:async()=>Buffer.from('source')}))
vi.mock('@/lib/skills/create-video',()=>({createVideo:(x:unknown)=>state.create(x)}))
vi.mock('@/lib/skills/get-video-status',()=>({getVideoStatus:(x:unknown)=>state.status(x)}))
vi.mock('@/lib/google-omni-video',()=>({fetchGoogleOmniVideoBytes:(x:unknown)=>state.google(x)}))
vi.mock('@/lib/video-retake-media',()=>({inspectRetakeSource:async()=>({width:1280,height:720,fps:24,duration:6}),extractRetakeContext:async()=>Buffer.from('context'),extractRetakeBoundaryFrames:vi.fn(),assembleRetake:(...x:unknown[])=>state.assemble(...x),RetakeDeliveryError:class extends Error{}}))
vi.mock('@/lib/billing/mcp-video',()=>({settleMcpVideoStatus:vi.fn()}))
import {createVideoRetake,advanceVideoRetake,retakeVideoMeta} from '@/lib/video-retake'
const base={userId:'owner',script:'Make the book red',images:[],videoUrl:'https://cdn.makaron.app/source.mp4',billingRequestId:'0e532fce-b833-4163-a545-5dc549991a86',retake:{start:2,end:4}}
beforeEach(()=>{state.row=null;vi.clearAllMocks();vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL','https://cdn.makaron.app')})
it('persists and resumes synchronous Omni output without re-querying or regenerating it',async()=>{
 const url='https://generativelanguage.googleapis.com/v1beta/files/result';state.create.mockResolvedValue({success:true,status:'completed',taskId:'google-omni-receipt',videoUrl:url});state.google.mockResolvedValue(Buffer.from('patch'));state.assemble.mockResolvedValue({bytes:Buffer.from('complete'),meta:{duration:6}})
 const result=await createVideoRetake({...base,videoModel:'google-omni'});expect(result).toMatchObject({success:true});expect(state.row).toMatchObject({stage:'saving_patch',provider_task_id:'google-omni-receipt',patch_url:url});expect(state.create).toHaveBeenCalledWith(expect.objectContaining({videoOperation:'edit',videoModel:'google-omni'}))
 const delivered=await advanceVideoRetake(result.taskId!,'owner');expect(delivered).toMatchObject({success:true,status:'completed'});expect(state.google).toHaveBeenCalledWith(url);expect(state.status).not.toHaveBeenCalled();expect(state.create).toHaveBeenCalledTimes(1)
})
it('rejects unsupported Grok creative references and exact endpoint controls before submitting',async()=>{
 expect(await createVideoRetake({...base,videoModel:'grok',images:['https://example.com/ref.jpg']})).toMatchObject({success:false});expect(state.create).not.toHaveBeenCalled();
 expect(await createVideoRetake({...base,videoModel:'grok',retake:{...base.retake,endFrame:{imageUrl:'https://example.com/end.jpg'}}})).toMatchObject({success:false});expect(state.create).not.toHaveBeenCalled()
})

it('submits one HappyWan native edit and resumes the same Alibaba task', async () => {
  const providerTaskId = 'modelstudio-happywan-27cea0aa-7158-4fc7-aa57-a5c460fadba6'
  const patchUrl = 'https://media.oss-ap-southeast-1.aliyuncs.com/edited.mp4'
  state.create.mockResolvedValue({ success: true, status: 'pending', taskId: providerTaskId })
  state.status.mockResolvedValue({ success: true, status: 'completed', videoUrl: patchUrl })
  state.assemble.mockResolvedValue({ bytes: Buffer.from('complete'), meta: { duration: 6 } })
  const input = { ...base, videoModel: 'happywan', videoResolution: '480p' as const }
  const result = await createVideoRetake(input)
  expect(result).toMatchObject({ success: true, videoModel: 'happywan', provider: 'modelstudio-happywan' })
  expect(state.row).toMatchObject({ stage: 'generating', model_id: 'happywan', resolution: '480p', provider_task_id: providerTaskId })
  expect(state.create).toHaveBeenCalledWith(expect.objectContaining({
    retake: undefined, videoOperation: 'edit', videoReferType: 'base',
    referenceVideoDuration: 2, duration: undefined, generateAudio: false,
  }))
  expect(await createVideoRetake(input)).toMatchObject({ success: true, taskId: result.taskId })
  expect(await advanceVideoRetake(result.taskId!, 'owner')).toMatchObject({ success: true, status: 'completed' })
  expect(state.status).toHaveBeenCalledWith({ taskId: providerTaskId, userId: 'owner' })
  expect(state.assemble).toHaveBeenCalledWith(expect.any(Buffer), expect.any(Buffer),
    expect.objectContaining({ model: 'happywan', start: 2, end: 4 }), undefined)
  expect(state.create).toHaveBeenCalledTimes(1)
})

it('validates HappyWan controls before submitting and enables audio only when requested', async () => {
  const input = { ...base, videoModel: 'happywan' }
  expect(await createVideoRetake({ ...input, videoResolution: '768p' })).toMatchObject({ success: false })
  expect(await createVideoRetake({ ...input, retake: { ...base.retake, endFrame: { imageUrl: 'https://example.com/end.jpg' } } }))
    .toMatchObject({ success: false })
  expect(state.create).not.toHaveBeenCalled()
  state.create.mockResolvedValue({ success: true, status: 'pending', taskId: 'modelstudio-happywan-task' })
  await createVideoRetake({ ...input, retake: { ...base.retake, audioMode: 'generated' } })
  expect(state.create).toHaveBeenCalledWith(expect.objectContaining({ videoOperation: 'edit', generateAudio: true }))
})

vi.mock('@/lib/evolink', () => ({ getEvolinkTask: vi.fn() }))
import { getEvolinkTask } from '@/lib/evolink'
import { settleMcpVideoStatus } from '@/lib/billing/mcp-video'
import { planRetake } from '@/lib/video-retake-contract'

it.each(['seedance-2.6', 'seedance-2.6-flash'])('keeps the %s native edit scoped to the owned Retake receipt', async videoModel => {
  const prefix = videoModel.endsWith('flash') ? 'sd26-f-' : 'sd26-'
  const input = { ...base, videoModel, images: ['https://cdn.makaron.app/mascot.jpg'],
    onBeforeProviderSubmit: vi.fn(), script: 'Edit @video1 with <<<image_1>>>.' }
  const taskId = 'task-unified-123-abc'
  const endpoint = videoModel + '-video-edit'
  state.create.mockResolvedValue({ success: true, taskId: prefix + taskId, providerModel: endpoint })
  state.assemble.mockResolvedValue({ bytes: Buffer.from('assembled') })
  const root = await createVideoRetake(input)
  expect(root).toMatchObject({ success: true, taskId: 'video-retake-' + base.billingRequestId, providerModel: endpoint })
  expect(state.create).toHaveBeenCalledWith(expect.objectContaining({
    retake: undefined, videoModel, images: input.images, referenceVideoDuration: 4,
    videoOperation: 'edit', videoReferType: 'base', videoResolution: '720p',
    aspectRatio: undefined, duration: undefined, generateAudio: false,
  }))
  expect(state.row.plan).toMatchObject({ contextStart: 1, contextEnd: 5, patchOffset: 1, generationDuration: 4 })
  expect(await createVideoRetake({ ...input, onBeforeProviderSubmit: undefined })).toMatchObject({ taskId: root.taskId })
  vi.mocked(getEvolinkTask).mockRejectedValueOnce(new Error('query failed'))
    .mockResolvedValueOnce({ taskId, status: 'completed', videoUrl: 'https://files.evolink.ai/edit.mp4' })
  expect(await advanceVideoRetake(root.taskId!, 'owner')).toMatchObject({ queryFailed: true, status: 'processing' })
  expect(settleMcpVideoStatus).not.toHaveBeenCalled()
  expect(await advanceVideoRetake(root.taskId!, 'owner')).toMatchObject({ status: 'completed' })
  expect(getEvolinkTask).toHaveBeenCalledWith(taskId, endpoint, expect.any(RegExp))
  expect(settleMcpVideoStatus).toHaveBeenCalledWith('owner', root.taskId, 'completed')
  expect(state.create).toHaveBeenCalledTimes(1)
  expect(state.status).not.toHaveBeenCalled()
})

it.each(['seedance-2.6', 'seedance-2.6-flash'])('validates %s duration, frame controls and audio before charging', async videoModel => {
  expect(() => planRetake({ start: 0, end: 1 }, 3.99, videoModel)).toThrow(/four seconds/)
  const input = { ...base, videoModel, onBeforeProviderSubmit: vi.fn() }
  for (const videoResolution of ['480p', '768p', ...(videoModel.endsWith('flash') ? ['4k' as const] : [])] as const) {
    expect(await createVideoRetake({ ...input, videoResolution })).toMatchObject({ success: false })
  }
  expect(await createVideoRetake({ ...input, retake: { ...base.retake, endFrame: { imageUrl: 'https://cdn.makaron.app/last.jpg' } } })).toMatchObject({ success: false })
  expect(state.create).not.toHaveBeenCalled()
  state.create.mockResolvedValue({ success: true, taskId: 'test-id' })
  await createVideoRetake({ ...input, videoResolution: '1080p', retake: { ...base.retake, audioMode: 'generated' } })
  expect(state.create).toHaveBeenCalledWith(expect.objectContaining({ generateAudio: true, videoResolution: '1080p' }))
})

it('retains the paid mode on Retake metadata and rejects reusing the request for another mode', async () => {
  const input = { ...base, videoModel: 'seedance-2.6', contentFilter: false, onBeforeProviderSubmit: vi.fn() }
  state.create.mockResolvedValue({ success:true, taskId:'sd26-task-unified-123', providerModel:'seedance-2.6-video-edit' })
  expect((await createVideoRetake(input)).success).toBe(true)
  expect(state.create.mock.calls[0][0].contentFilter).toBe(false)
  expect(retakeVideoMeta(state.row).contentFilter).toBe(false)
  expect((await createVideoRetake({...input, contentFilter:undefined})).success).toBe(false)
  expect(state.create).toHaveBeenCalledTimes(1)
})
