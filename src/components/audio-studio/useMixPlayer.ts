'use client'
import { useCallback, useEffect, useRef, useState } from 'react'

export type Layer = { url: string; title: string; gain: number; locked?: boolean }
const bins = 160
export function useMixPlayer(layers: Layer[], duration: number, solo: string | null) {
  const context = useRef<AudioContext | null>(null)
  const cache = useRef(new Map<string, Promise<AudioBuffer>>())
  const voices = useRef<AudioBufferSourceNode[]>([])
  const generation = useRef(0)
  const frame = useRef(0)
  const [playing, setPlaying] = useState(false)
  const [position, setPosition] = useState(0)
  const [waves, setWaves] = useState<Record<string, number[]>>({})
  const [error, setError] = useState('')
  const load = useCallback((url: string) => {
    const ctx = (context.current ??= new AudioContext())
    const existing = cache.current.get(url)
    if (existing) return existing
    const pending = fetch(url)
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status))
        const b = await ctx.decodeAudioData(await r.arrayBuffer())
        const channel = b.getChannelData(0)
        const peaks = Array.from({ length: bins }, (_, i) => {
          const end = Math.floor(((i + 1) * channel.length) / bins)
          let peak = 0
          for (let j = Math.floor((i * channel.length) / bins); j < end; j += 4)
            peak = Math.max(peak, Math.abs(channel[j]))
          return peak
        })
        setWaves((w) => ({ ...w, [url]: peaks }))
        return b
      })
      .catch((e) => {
        cache.current.delete(url)
        throw e
      })
    cache.current.set(url, pending)
    return pending
  }, [])
  const stop = useCallback(() => {
    generation.current++
    cancelAnimationFrame(frame.current)
    for (const voice of voices.current) {
      try {
        voice.stop()
      } catch {}
      voice.disconnect()
    }
    voices.current = []
    setPlaying(false)
    setPosition(0)
  }, [])
  useEffect(() => {
    stop()
    for (const l of layers) void load(l.url).catch(() => {})
  }, [layers, solo, duration, load, stop])
  useEffect(
    () => () => {
      stop()
      void context.current?.close()
      context.current = null
      cache.current.clear()
    },
    [stop],
  )
  const play = async () => {
    stop()
    setError('')
    const run = generation.current
    const ctx = (context.current ??= new AudioContext())
    try {
      await ctx.resume()
      const active = layers.filter((l) => l.gain > 0 && (!solo || l.url === solo))
      const buffers = await Promise.all(active.map((l) => load(l.url)))
      if (run !== generation.current || !active.length) return
      const start = ctx.currentTime + 0.05
      buffers.forEach((buffer, i) => {
        const voice = ctx.createBufferSource(),
          gain = ctx.createGain()
        voice.buffer = buffer
        gain.gain.value = active[i].gain
        voice.connect(gain).connect(ctx.destination)
        voices.current.push(voice)
        voice.start(start)
        voice.stop(start + duration)
      })
      setPlaying(true)
      const tick = () => {
        const time = Math.max(0, ctx.currentTime - start)
        if (time >= duration) {
          stop()
          return
        }
        setPosition(time)
        frame.current = requestAnimationFrame(tick)
      }
      tick()
    } catch (e) {
      stop()
      setError(e instanceof Error ? e.message : String(e))
    }
  }
  return { waves, playing, position, play, stop, error }
}
