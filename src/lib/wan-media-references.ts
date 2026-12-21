import type { CreateVideoInput } from './skills/create-video'

export function prepareReferences(prompt: string, input: CreateVideoInput, videos: string[], model: 'HappyWan' | 'Redberry' = 'HappyWan') {
  const mapped = new Map<number, string>()
  const images: string[] = []
  let videoIndex = input.videoUrl ? 1 : 0
  const text = prompt.replace(/<<<(?:image|media)_(\d+)>>>/gi, (_match, raw: string) => {
    const index = Number(raw)
    const existing = mapped.get(index)
    if (existing) return existing
    const image = input.images[index - 1]
    let label: string
    if (image) label = `Image ${images.push(image)}`
    else if (index > 0 && index <= input.images.length && videoIndex < videos.length) label = `Video ${++videoIndex}`
    else throw new Error(`${model} media reference ${index} has no corresponding input.`)
    mapped.set(index, label)
    return label
  }).replace(/<<<(image|video|audio)_(\d+)>>>|@audio(\d+)/gi, (_match, type: string | undefined, index: string | undefined, audio: string | undefined) => {
    const number = Number(index ?? audio)
    const kind = type?.toLowerCase() === 'video' ? 'Video' : 'Audio'
    const count = kind === 'Video' ? videos.length : input.audioUrls?.length ?? 0
    if (number < 1 || number > count) throw new Error(`${model} ${kind} ${number} has no corresponding input.`)
    return `${kind} ${number}`
  })
  return { prompt: text, images: mapped.size ? images : input.images.filter(Boolean) }
}

export async function inspectReferences({ images, videos, audio }: { images: string[]; videos: string[]; audio: string[] }, model: 'HappyWan' | 'Redberry' = 'HappyWan') {
  const redberry = model === 'Redberry'
  const maxVideoMB = redberry ? 200 : 100
  if (!images.length && !videos.length && !audio.length) return []
  const [{ default: sharp }, { readProviderImage }, { inspectProviderMedia }] = await Promise.all([
    import('sharp'), import('./provider-image-preflight'), import('./provider-media-inspection'),
  ])
  for (const [i, url] of images.entries()) {
    try {
      const meta = await sharp(await readProviderImage(url, 30_000_000, { muleAsset: redberry }), { limitInputPixels: 64_000_000 }).metadata()
      if ((!['jpeg', 'png', 'webp', 'heif'].includes(meta.format ?? '') && !(redberry && ['tiff', 'gif'].includes(meta.format ?? ''))) ||
        (redberry && Math.max(meta.width!, meta.height!) > 8 * Math.min(meta.width!, meta.height!)) ||
        [meta.width, meta.height].some(side => !side || side < 240 || side > 8000)) throw new Error()
    } catch {
      throw new Error(`${model} image ${i + 1} must be JPEG, PNG, WebP or HEIC, 240–8000 px per side and at most 30 MB.`)
    }
  }
  const videoSeconds: number[] = []
  for (const [kind, urls] of [['video', videos], ['audio', audio]] as const) {
    let total = 0
    for (const [i, url] of urls.entries()) {
      const clip = await inspectProviderMedia(url, kind, kind === 'video' ? maxVideoMB * 1_000_000 : 15_000_000, redberry).catch(() => null)
      const validTrack = clip && (kind === 'video'
        ? clip.formats.includes('mp4') && clip.fps >= 24 && clip.fps <= 60
        : clip.hasAudio && clip.formats.some(format => ['wav', 'mp3'].includes(format)))
      if (!validTrack || !clip || !Number.isFinite(clip.seconds) || clip.seconds < 2 || clip.seconds > 45) {
        const format = kind === 'video' ? `MP4/MOV at 24–60 fps, up to ${maxVideoMB} MB` : 'WAV/MP3, up to 15 MB'
        throw new Error(`${model} ${kind} ${i + 1} must be readable, 2–45 seconds, ${format}.`)
      }
      total += clip.seconds
      if (total > 45) throw new Error(`${model} ${kind} references must total at most 45 seconds.`)
      if (kind === 'video') videoSeconds.push(clip.seconds)
    }
  }
  return videoSeconds
}
