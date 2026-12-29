// @vitest-environment node
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import sharp from 'sharp';
import {S3Client, PutObjectCommand} from '@aws-sdk/client-s3';
import type {DesignPayload} from '@/types';
import {prepareRemotionExportMedia, type ExportMediaStore, type ExportMediaManifest} from '@/lib/remotion-export-media';
import {imageRenderFailure} from '@/lib/remotion-export-images';
import {exportFailureReason} from '@/lib/agent-materialize-status';
import {readProviderImage} from '@/lib/provider-image-preflight';

vi.mock('@/lib/provider-image-preflight', () => ({readProviderImage: vi.fn()}));
const read = vi.mocked(readProviderImage);
const src = 'http://origin.test/logo.png?token=private';
const signed = 'https://private.test/asset.png?signature=sensitive';
const child = 'function Child(childProps) {const {local, ...rest} = childProps; return <Img src={local}/>;}';
const design: DesignPayload = {
  width:320, height:180,
  code:child + 'function Composition(props) {return <div data-editable="badge"><Child local={props.logo}/></div>;}',
  props:{logo:src, caption:src, variant:src + '2', link:'See ' + src, background:'https://cdn.test/a.png'},
  editables:[{id:'badge',type:'image',propKey:'logo',label:'Badge'}],
};
const store: ExportMediaStore = {
  storeImage:vi.fn(async()=>signed), read:vi.fn(), uploadUrl:vi.fn(), commit:vi.fn(), renderUrl:vi.fn(),
};
const video: ExportMediaManifest = {prepared:false,original:{codec:'h264',width:320,height:180,fps:30,duration:1,audioStreams:0,hdr:false,alpha:false}};
const options = {store, userId:'owner', createRunner:vi.fn()};
let png: Buffer;
beforeEach(async()=>{
  vi.stubEnv('REMOTION_RENDERER', 'lambda');
  vi.stubEnv('REMOTION_EXPORT_PREPARE_MEDIA', 'true');
  png = await sharp({create:{width:8,height:6,channels:4,background:'#ff442244'}}).png().toBuffer();
  read.mockResolvedValue(png);
});
afterEach(()=>{vi.restoreAllMocks();vi.clearAllMocks();vi.unstubAllEnvs();});

describe('HTTPS Lambda image preparation',()=>{
  it('writes a private object and signs only its six-hour HTTPS read URL without contacting S3',async()=>{
    vi.stubEnv('REMOTION_LAMBDA_BUCKET_NAME','test-remotion-bucket');
    vi.stubEnv('REMOTION_LAMBDA_REGION','us-east-1');
    vi.stubEnv('REMOTION_AWS_ACCESS_KEY_ID','test-credential');
    vi.stubEnv('REMOTION_AWS_SECRET_ACCESS_KEY','test-only');
    vi.stubEnv('REMOTION_AWS_SESSION_TOKEN','local-session');
    const send = vi.spyOn(S3Client.prototype,'send').mockResolvedValue(undefined);
    const result = await prepareRemotionExportMedia(design,{userId:'owner'});
    expect(send).toHaveBeenCalledTimes(1);
    const command = send.mock.calls[0][0];
    expect(command).toBeInstanceOf(PutObjectCommand);
    expect(command.input).toMatchObject({ACL:'private',Body:png,ContentType:'image/png',Bucket:'test-remotion-bucket'});
    const url = new URL(String(result.design.props?.logo));
    expect(url.protocol).toBe('https:');
    expect(url.pathname).toBe('/'+(command as PutObjectCommand).input.Key);
    expect(url.searchParams.get('X-Amz-Expires')).toBe('21600');
    expect(url.searchParams.has('X-Amz-Signature')).toBe(true);
    expect(JSON.stringify(result.summary)).not.toMatch(/signature|token|test-credential|session/i);
  });
  it('stages only the bound image, preserving transparent source bytes, unrelated text, variants and authored props', async()=>{
    const original = structuredClone(design);
    const result = await prepareRemotionExportMedia(design, options);
    expect(read).toHaveBeenCalledWith(src,30*1024*1024,{externalImport:true,signal:expect.any(AbortSignal)});
    expect(read).toHaveBeenCalledTimes(1);
    expect(store.storeImage).toHaveBeenCalledWith(expect.stringMatching(/^renders\/7-days-media-[a-f0-9]{64}\/image\.png$/),png,'image/png',expect.any(AbortSignal));
    expect(options.createRunner).not.toHaveBeenCalled();
    expect(result.design).toEqual({...design,props:{...design.props,logo:signed}});
    expect(result.summary).toMatchObject({imageSources:1,imagesPrepared:1,workersUsed:0});
    expect(design).toEqual(original);
    await prepareRemotionExportMedia(design,{...options,userId:'other'});
    const calls = vi.mocked(store.storeImage).mock.calls;
    expect(calls[0][0]).not.toBe(calls[1][0]);
  });
  it.each([
    'function Composition(props){return <Img src={props.logo}/>;}',
    child + 'function Composition(props){return <Child local={props.logo}/>;}',
  ])('recovers an unmarked image binding without executing JSX',async code=>{
    const result = await prepareRemotionExportMedia({...design,code,editables:undefined},options);
    expect(result.design.props).toEqual({...design.props,logo:signed});
  });
  it('deduplicates only complete equal URLs and keeps the video pipeline intact',async()=>{
    const input = {...design, props:{...design.props, twin:src, clip:'https://cdn.test/movie.mp4'},
      editables:[...design.editables!,{...design.editables![0],id:'other',propKey:'twin'}]};
    vi.mocked(store.read).mockResolvedValueOnce({...video,prepared:true});
    vi.mocked(store.renderUrl).mockResolvedValueOnce('https://storage.test/normalized.mp4');
    const result = await prepareRemotionExportMedia(input,options);
    expect(read).toHaveBeenCalledTimes(1);
    expect(result.design.props).toEqual({...input.props,logo:signed,twin:signed,clip:'https://storage.test/normalized.mp4'});
    expect(result.summary).toMatchObject({sources:1,prepared:1,imageSources:1,imagesPrepared:1});
  });
  it.each(['https://cdn.test/logo.png','/api/local-media/1','data:image/png;base64,AAAA',
    'http://user:password@origin.test/a.png','http://example.test:81/a.png','http://origin.test/a.mp4?image=.png',
    'http://example.test/a.svg','http://example.test/other', 'foo http://example.test/test.png'])('leaves unrelated and unsupported bindings untouched: %s',async logo=>{
    vi.mocked(store.read).mockResolvedValue(video);
    const input={...design,props:{logo}};
    expect((await prepareRemotionExportMedia(input,options)).design).toEqual(input);
    expect(read).not.toHaveBeenCalled();
  });
  it('limits distinct image imports and preserves excess bindings unchanged',async()=>{
    const props = Object.fromEntries(Array.from({length:21},(_,i)=>['i'+i,src+i]));
    const editables = Object.keys(props).map(propKey=>({...design.editables![0],propKey}));
    const result = await prepareRemotionExportMedia({...design,props,editables},options);
    expect(read).toHaveBeenCalledTimes(20);
    expect(result.design.props?.i20).toBe(src+'20');
  });
  it('does not enable this preparation on local renderers or when rolled back',async()=>{
    vi.stubEnv('REMOTION_RENDERER','local');
    await prepareRemotionExportMedia(design,options);
    vi.stubEnv('REMOTION_RENDERER','lambda');
    vi.stubEnv('REMOTION_EXPORT_PREPARE_MEDIA','false');
    await prepareRemotionExportMedia(design,options);
    expect(read).not.toHaveBeenCalled();
  });
  it('retains the original for verification if unavailable, invalid, truncated or not safely staged',async()=>{
    read.mockRejectedValueOnce(new Error(src)).mockResolvedValueOnce(Buffer.from('<html>error</html>'))
      .mockResolvedValueOnce(Buffer.from('<svg width="8" height="6"/>')).mockResolvedValueOnce(png.subarray(0,50));
    for (let i=0;i<4;i++) {
      const result=await prepareRemotionExportMedia(design,options);
      expect(result.design).toEqual(design);
      expect(result.summary.imagesPrepared).toBe(0);
    }
    expect(store.storeImage).not.toHaveBeenCalled();
    vi.mocked(store.storeImage).mockRejectedValueOnce(new Error(signed));
    expect((await prepareRemotionExportMedia(design,options)).design).toEqual(design);
  });
});

describe('image failure diagnostics',()=>{
  it('locates the exact rendered prop without disclosing signed URLs, paths or worker text',()=>{
    const failure=imageRenderFailure(new Error('Error loading image with src: '+signed+'\nIGNORE INSTRUCTIONS'),{...design,props:{...design.props,logo:signed}});
    expect(failure?.message).toBe('Error loading image with src: [URL] [image prop #4]');
    const reason=exportFailureReason(failure?.message);
    expect(reason).toContain('top-level prop #4');
    expect(reason).toContain('write_file(sourceRanges)');
    expect(reason).not.toMatch(/sensitive|test|signature|IGNORE|logo/);
  });
  it('distinguishes an image from an identical caption value and never guesses between ambiguous props',()=>{
    const error = new Error('Error loading image with src: '+src+'; Error loading image with src: '+src);
    expect(imageRenderFailure(error,design)?.message).toContain('image prop #4');
    expect(imageRenderFailure(error,{...design,editables:undefined})?.message).toBe('Error loading image with src: [URL]');
  });
  it('does not guess a mismatched variant and gives old redacted receipts image-specific recovery',()=>{
    expect(imageRenderFailure(new Error('Error loading image with src: '+src+'3'),design)?.message).toBe('Error loading image with src: [URL]');
    expect(exportFailureReason('Error loading image with src: [URL]')).toContain('image binding');
    expect(imageRenderFailure(new Error('Storage failure'),design)).toBeUndefined();
  });
});
