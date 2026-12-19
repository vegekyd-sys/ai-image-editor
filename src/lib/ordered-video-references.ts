import type { CreateVideoInput } from './skills/create-video'

// Timeline indices can be sparse and interleave stills and videos. Each provider numbers
// each type separately. Explicit videoUrl precedes timeline video references.
export function orderedVideoReferences(input: CreateVideoInput, label = 'Muse') {
  const videos = [...(input.videoUrl ? [input.videoUrl] : []), ...(input.videoUrls ?? [])]
  const audio = input.audioUrls ?? []
  const indices = [...new Set(Array.from(input.script.matchAll(/<<<(?:image|media)_(\d+)>>>/g), m => Number(m[1])))]
  const images = indices.length ? indices.map(n => input.images[n - 1]).filter(Boolean) : input.images.filter(Boolean)
  const types = new Map<number,string>()
  let i = 0
  let v = Number(Boolean(input.videoUrl))
  for (const n of indices) {
    if (input.images[n - 1]) types.set(n, '@Image' + ++i)
    else if (input.timelineVideoIndices?.includes(n)) types.set(n, '@Video' + ++v)
    else throw new Error('Missing ' + label + ' timeline reference.')
  }
  const prompt = input.script.trim()
    .replace(/<<<(?:image|media)_(\d+)>>>/g, (_, n) => types.get(Number(n))!)
    .replace(/<<<(audio|video)_(\d+)>>>/g, (_, type, n) => (type === 'audio' ? '@Audio' : '@Video') + n)
  const counts: Record<string,number> = { Image: images.length, Audio: audio.length, Video: videos.length }
  for (const [,type,n] of prompt.matchAll(/@(Image|Video|Audio)(\d+)/g)) {
    if (+n < 1 || +n > counts[type]) throw new Error('Missing ' + label + ' reference @' + type + n)
  }
  for (const source of [...images, ...videos, ...audio]) {
    const url = new URL(source)
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Use HTTPS media URLs.')
  }
  return { images, videos, audio, prompt }
}
