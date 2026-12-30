/** Runs in the disposable media VM (or the local worker), never in the Lambda renderer. */
export const EXPORT_MEDIA_PREPARATION_SCRIPT = String.raw`
(async () => {
const fs = require('node:fs/promises');
const {createReadStream, createWriteStream} = require('node:fs');
const {Readable, Transform} = require('node:stream');
const {pipeline} = require('node:stream/promises');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const path = require('node:path');
const exec = promisify(execFile);
const root = process.cwd();
const config = JSON.parse(await fs.readFile(path.join(root, 'request.json'), 'utf8'));
const controller = new AbortController();
process.once('SIGTERM', () => controller.abort());
const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(config.timeoutMs || 240000)]);
const input = path.join(root, 'source.bin');
const output = path.join(root, 'prepared.mp4');
const manifestFile = path.join(root, 'result.json');
const maxBytes = config.maxBytes || 2 * 1024 ** 3;
const reserveBytes = 512 * 1024 ** 2;
function binary(name, packageName) {
  if (name === 'ffmpeg' && process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  if (name === 'ffprobe' && process.env.FFPROBE_PATH) return process.env.FFPROBE_PATH;
  try { const p = require(packageName); return typeof p === 'string' ? p : p.path; } catch { return name; }
}
const ffmpeg = binary('ffmpeg', 'ffmpeg-static');
const ffprobe = binary('ffprobe', 'ffprobe-static');
async function probe(file, remote = false) {
  const {stdout} = await exec(ffprobe, ['-v','error','-protocol_whitelist',remote ? 'http,https,tcp,tls,crypto' : 'file,pipe',
    '-show_format','-show_streams','-of','json',file], {signal,timeout:30000,maxBuffer:4*1024**2});
  const result = JSON.parse(stdout);
  const streams = result.streams || [];
  const v = streams.find(s => s.codec_type === 'video' && !s.disposition?.attached_pic);
  if (!v && streams.some(s => s.codec_type === 'audio')) throw new Error('Video metadata unavailable: audio stream only');
  if (!v || !v.width || !v.height) throw new Error('Video metadata unavailable');
  const rate = String(v.avg_frame_rate || v.r_frame_rate || '0/1').split('/').map(Number);
  const rotation = Number((v.side_data_list || []).find(s => s.rotation !== undefined)?.rotation || v.tags?.rotate || 0);
  const rotated = Math.abs(rotation % 180) === 90;
  // The MOV demuxer also handles QuickTime and 3GP. Only keep known MP4 brands byte-for-byte.
  const mp4 = result.format?.format_name?.split(',').includes('mp4')
    && /^(isom|iso[0-9]|mp4[12]|avc1|dash|M4V |MSNV)$/.test(result.format.tags?.major_brand || '');
  return {...(config.retainSource ? {mp4} : {}),codec:v.codec_name,pixelFormat:v.pix_fmt,colorRange:v.color_range,width:rotated?v.height:v.width,height:rotated?v.width:v.height,
    fps:rate[1] ? rate[0]/rate[1] : rate[0],duration:Number(result.format?.duration || v.duration),
    // iPhone files carry undecodable tracks (APAC spatial audio, mebx metadata); map only decodable audio by index.
    videoIndex:v.index,audioIndexes:streams.filter(s=>s.codec_type==='audio' && s.codec_name && s.codec_name!=='unknown' && s.codec_name!=='none').map(s=>s.index),
    bitrate:Number(v.bit_rate || result.format?.bit_rate || 0),audioStreams:streams.filter(s=>s.codec_type==='audio' && s.codec_name && s.codec_name!=='unknown' && s.codec_name!=='none').length,
    hdr:['smpte2084','arib-std-b67'].includes(v.color_transfer),
    alpha:/^(yuva|gbrap|rgba|bgra|argb|abgr)/.test(v.pix_fmt || '') || v.tags?.alpha_mode === '1'
      || streams.filter(s=>s.codec_type==='video' && !s.disposition?.attached_pic).length > 1};
}
async function download(url) {
  const disk = await fs.statfs(root);
  const budget = Math.min(maxBytes, Number(disk.bavail) * Number(disk.bsize) - reserveBytes);
  if (budget <= 0) throw new Error('Insufficient temporary disk for export media preparation');
  const response = await fetch(url,{signal,redirect:config.retainSource?'manual':'follow'});
  if (config.retainSource && response.status !== 200) {
    await response.body?.cancel();
    throw new Error('Temporary video source HTTP ' + response.status + '. Check or replace the clip before exporting again.');
  }
  if (!response.ok || !response.body) throw new Error('Source HTTP ' + response.status);
  const declared = Number(response.headers.get('content-length'));
  if (declared > budget) { await response.body.cancel(); throw new Error('Source exceeds export media disk budget'); }
  let bytes = 0;
  const limit = new Transform({transform(chunk,encoding,done) {
    bytes += chunk.length;
    done(bytes > budget ? new Error('Source exceeds export media disk budget') : null,chunk);
  }});
  await pipeline(Readable.fromWeb(response.body),limit,createWriteStream(input),{signal});
  if (!bytes || (declared > 0 && bytes !== declared)) throw new Error('Incomplete source download');
}
try {
  if (config.action === 'upload') {
    const stat = await fs.stat(output);
    const response = await fetch(config.uploadUrl,{method:'PUT',headers:{'Content-Type':'video/mp4','Content-Length':String(stat.size)},
      body:Readable.toWeb(createReadStream(output)),duplex:'half',signal});
    if (!response.ok) throw new Error('Prepared media upload HTTP ' + response.status);
    await response.body?.cancel();
  } else {
    await fs.rm(input,{force:true}); await fs.rm(output,{force:true}); await fs.rm(manifestFile,{force:true});
    // A remote metadata read uses Range; ordinary H.264 sources need no full download/transcode.
    // Expiring sources always need the bytes. Download once, without probing through redirects.
    let stagedSource = Boolean(config.retainSource);
    if (stagedSource) await download(config.url);
    const original = stagedSource ? await probe(input) : await probe(config.url,true).catch(async () => {
      signal.throwIfAborted();
      await download(config.url);
      stagedSource = true;
      return probe(input);
    });
    const targetFps = Math.min(original.fps || config.fps, config.fps);
    const highResolution = original.width * original.height >= 3840 * 2160;
    const needsPreparation = !original.alpha && (original.codec !== 'h264' || original.pixelFormat !== 'yuv420p'
      || (highResolution && original.fps > config.fps + 0.1) || original.bitrate > 50000000);
    if (!needsPreparation && (!stagedSource || original.alpha)) {
      await fs.writeFile(manifestFile,JSON.stringify({prepared:false,original,reason:original.alpha?'preserve-alpha':'compatible'}));
    } else {
      if (!stagedSource) await download(config.url);
      const local = stagedSource ? original : await probe(input);
      if (local.codec !== original.codec || local.width !== original.width || local.height !== original.height
        || !Number.isFinite(local.duration) || local.duration <= 0) throw new Error('Source changed while preparing export');
      let outputBudget = maxBytes;
      const keepOriginal = config.retainSource && local.mp4 && !needsPreparation;
      if (keepOriginal) {
        // Download already enforced the disk reserve. Rename in place, even near the 2 GiB limit.
        await fs.rename(input,output);
      } else {
        const disk = await fs.statfs(root);
        outputBudget = Math.min(maxBytes,Number(disk.bavail)*Number(disk.bsize)-reserveBytes);
        if (outputBudget <= 0) throw new Error('Insufficient temporary disk for prepared media');
        const args = ['-hide_banner','-loglevel','error','-nostdin','-y','-protocol_whitelist','file,pipe','-i',input,
          '-map','0:'+local.videoIndex,...local.audioIndexes.flatMap(i=>['-map','0:'+i])];
        if (needsPreparation) {
          const filters = [];
          if (original.hdr) filters.push('zscale=t=linear:npl=100','format=gbrpf32le','tonemap=tonemap=hable:desat=0','zscale=p=bt709:t=bt709:m=bt709:r=tv');
          filters.push('fps='+targetFps);
          // format=yuv420p alone can retain full-range samples and produce yuvj420p on FFmpeg 7.
          // HDR already sets TV range in the tone-mapping filter above.
          if (!original.hdr && local.colorRange === 'pc') {
            filters.push('scale=in_range=full:out_range=tv','format=yuv420p');
            args.push('-color_range','tv');
          }
          filters.push('pad=ceil(iw/2)*2:ceil(ih/2)*2','format=yuv420p');
          args.push('-vf',filters.join(','),'-c:v','libx264','-preset','veryfast','-crf','18',
            '-g',String(Math.max(1,Math.round(targetFps))),'-keyint_min','1','-sc_threshold','0','-threads','4',
            '-c:a','aac','-b:a','192k','-map_metadata','-1');
          if (original.hdr) args.push('-color_primaries','bt709','-color_trc','bt709','-colorspace','bt709');
        } else {
          // Stage a seekable cache copy without re-encoding compatible streams.
          args.push('-c','copy');
        }
        await exec(ffmpeg,[...args,'-movflags','+faststart','-fs',String(Math.floor(outputBudget)),output],
          {signal,timeout:config.timeoutMs||240000,maxBuffer:1024**2});
      }
      const prepared = await probe(output);
      if (config.retainSource && !prepared.mp4) throw new Error('Expected a prepared MP4 video');
      const bytes = (await fs.stat(output)).size;
      const width = needsPreparation ? Math.ceil(original.width/2)*2 : original.width;
      const height = needsPreparation ? Math.ceil(original.height/2)*2 : original.height;
      const failures = [];
      if (!bytes || bytes > outputBudget) failures.push('bytes '+bytes+' outside 1..'+outputBudget);
      if (prepared.codec !== 'h264') failures.push('codec '+prepared.codec+' expected h264');
      if (prepared.pixelFormat !== 'yuv420p') failures.push('pixel format '+prepared.pixelFormat+' expected yuv420p');
      if (prepared.width !== width || prepared.height !== height) {
        failures.push('dimensions '+prepared.width+'x'+prepared.height+' expected '+width+'x'+height);
      }
      if (prepared.audioStreams !== original.audioStreams) failures.push('audio streams '+prepared.audioStreams+' expected '+original.audioStreams);
      if (!Number.isFinite(prepared.duration) || Math.abs(prepared.duration-original.duration) > Math.max(0.15,2/targetFps)) {
        failures.push('duration '+prepared.duration+'s expected '+original.duration+'s');
      }
      if (failures.length) throw new Error('Prepared media failed validation: '+failures.join(', '));
      // Validate the complete file, not just its first packet / metadata.
      await exec(ffmpeg,['-v','error','-xerror','-protocol_whitelist','file,pipe','-i',output,'-f','null','-'],
        {signal,timeout:config.timeoutMs||240000,maxBuffer:1024**2});
      await fs.writeFile(manifestFile,JSON.stringify({prepared:true,original,output:prepared,bytes,
        ...(!needsPreparation?{reason:config.retainSource?'temporary-source':'remote-probe-fallback'}:{})}));
    }
  }
} catch (error) {
  await fs.rm(output,{force:true}); await fs.rm(manifestFile,{force:true});
  console.error(signal.aborted?'Export media preparation timed out or was cancelled':
    String(error.message || 'Export media preparation failed').replace(/https?:\/\/[^\s"'<>]+/g,'[URL]').slice(0,600));
  process.exitCode = 1;
} finally { await fs.rm(input,{force:true}); }
})().catch(() => { console.error('Export media worker could not initialize'); process.exitCode = 1; });
`;
