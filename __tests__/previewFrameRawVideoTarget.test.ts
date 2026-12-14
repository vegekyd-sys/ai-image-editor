// @vitest-environment node
import {expect,it,vi} from 'vitest';
const stubs=vi.hoisted(()=>({extract:vi.fn(),read:vi.fn(),write:vi.fn()}));
vi.mock('@/lib/video-frame',()=>({extractVideoFrames:stubs.extract}));
vi.mock('@/lib/workspace',()=>({readFile:stubs.read,writeFile:stubs.write}));
import {createTools} from '@/lib/agent-tools';
it('inspects a targeted source video even when it has a published composition and a cached draft',async()=>{
  const sharp=(await import('sharp')).default;
  const image=await sharp({create:{width:320,height:240,channels:3,background:'blue'}}).jpeg().toBuffer();
  stubs.extract.mockResolvedValue([image,image]);stubs.write.mockResolvedValue({storageUrl:'https://example.com/frame.jpg'});
  const rows=[{type:'video',design_path:'code/old-overlay.json',video_meta:{videoUrl:'https://example.com/original.mp4',duration:30.05,fps:30}}];
  const query:any={select:()=>query,eq:()=>query,order:async()=>({data:rows})};
  const ctx:any={userId:'owner',projectId:'project',snapshotImages:['https://example.com/original.mp4'],currentSnapshotIndex:0,explicitMediaIndices:[1],supabase:{from:()=>query},__lastDesignPayload:{code:'old Remotion code',animation:{durationInSeconds:30,fps:30}}};
  const tool=createTools(ctx,{spec:{provider:'openrouter',supportsImageInput:true}} as any).preview_frame;
  const result:any=await(tool.execute as any)({media_index:1,timestamps:[27.5,29.5]});
  expect(result.source).toBe('video-contact-sheet');
  expect(stubs.extract).toHaveBeenCalledTimes(1);
  expect(stubs.extract).toHaveBeenCalledWith('https://example.com/original.mp4',[27.5,29.5],{signal:undefined});
  expect(stubs.read).not.toHaveBeenCalled();
});
it('finds a video published server-side after the run loaded its Media Index',async()=>{
  const sharp=(await import('sharp')).default;
  const image=await sharp({create:{width:320,height:240,channels:3,background:'red'}}).jpeg().toBuffer();
  stubs.extract.mockReset();stubs.extract.mockResolvedValue([image,image]);stubs.write.mockResolvedValue({storageUrl:'https://example.com/frame.jpg'});
  // Retake inserts snapshot 3 directly in the database; this run still holds only 1-2.
  const rows=[
    {id:'a',type:null,image_url:'https://example.com/avatar.jpg',sort_order:0,video_meta:null},
    {id:'b',type:'video',image_url:'https://example.com/poster.jpg',sort_order:1,video_meta:{videoUrl:'https://example.com/original.mp4',duration:60,fps:30,status:'completed'}},
    {id:'c',type:'video',image_url:'https://example.com/retake-poster.jpg',sort_order:2,video_meta:{videoUrl:'https://example.com/retake-final.mp4',duration:60,fps:30,status:'completed'}},
  ];
  const query:any={select:()=>query,eq:()=>query,order:async()=>({data:rows,error:null})};
  const ctx:any={userId:'owner',projectId:'project',snapshotImages:['https://example.com/avatar.jpg','https://example.com/original.mp4'],currentSnapshotIndex:1,explicitMediaIndices:[],supabase:{from:()=>query}};
  const tool=createTools(ctx,{spec:{provider:'openrouter',supportsImageInput:true}} as any).preview_frame;
  const result:any=await(tool.execute as any)({media_index:3,timestamps:[3.2,3.9]});
  expect(result.error).toBeUndefined();
  expect(ctx.snapshotImages).toHaveLength(3);
  expect(stubs.extract).toHaveBeenCalledWith('https://example.com/retake-final.mp4',[3.2,3.9],{signal:undefined});
});
it('still rejects a Media Index the timeline does not have',async()=>{
  const query:any={select:()=>query,eq:()=>query,order:async()=>({data:[{id:'a',type:null,image_url:'https://example.com/a.jpg',sort_order:0,video_meta:null}],error:null})};
  const ctx:any={userId:'owner',projectId:'project',snapshotImages:['https://example.com/a.jpg'],currentSnapshotIndex:0,explicitMediaIndices:[],supabase:{from:()=>query}};
  const tool=createTools(ctx,{spec:{provider:'openrouter',supportsImageInput:true}} as any).preview_frame;
  expect(await(tool.execute as any)({media_index:3,timestamps:[1]})).toEqual({error:'Invalid index 3. Available: 1-1'});
});
