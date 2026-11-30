'use client'
import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  AudioLines,
  AudioWaveform,
  Check,
  Clapperboard,
  Download,
  Headphones,
  Layers3,
  LockKeyhole,
  Mic2,
  Music2,
  Play,
  Save,
  SlidersHorizontal,
  Square,
  Trash2,
  UnlockKeyhole,
  Volume2,
  VolumeX,
} from 'lucide-react'
import { useLocale } from '@/lib/i18n'
import {
  languages,
  LOCAL_MIX,
  SEPARATE,
  VIDEO_DUB,
  VIDEO_SOUND,
  type Seed15Request,
} from '@/lib/seed-audio15-contract'
import { useMixPlayer, type Layer } from './useMixPlayer'
import AudioFilePicker from './AudioFilePicker'
import VideoRetakeTimeline from '../VideoRetakeTimeline'
import s from './AudioStudio.module.css'

type Mode = 'edit' | 'separate' | 'sound' | 'dub'
type Asset = {
  id: string
  url: string
  title: string
  duration: number
  group?: string
  tags?: string
  range?: { start_sec: number; end_sec: number }
}
type Output = {
  audioUrl: string
  videoUrl?: string
  title: string
  duration: number
  subtitles?: { url: string; format: string; language: string }[]
}
type Receipt = {
  requestId: string
  status: string
  message?: string
  tracks?: Output[]
  credits?: number
  firstTrackIndex?: number
}
type Job = { request_id: string; request: Seed15Request; status: string; result: Receipt | null }
type Library = { title: string; audio: Asset[]; videos: Asset[]; jobs: Job[] }
const modes = [
  ['edit', SlidersHorizontal],
  ['separate', Layers3],
  ['sound', Clapperboard],
  ['dub', Mic2],
] as const
// i18n-ignore: brand and media format identifiers.
const brand = 'Makaron',
  mixFormat = 'WAV · 48 kHz',
  videoFormats = 'MP4 / MOV',
  audioFormats = 'WAV / MP3'
const endpoint = '/api/audio/seed-1.5'
const clock = (n: number) => Math.floor(n / 60) + ':' + (n % 60).toFixed(2).padStart(5, '0')
const isMode = (value: string | null): value is Mode => modes.some(([m]) => m === value)
const decode = async (r: Response) => {
  const v = await r.json()
  if (!r.ok) throw Object.assign(new Error(v.error || String(r.status)), { status: r.status })
  return v
}
function Wave({ peaks }: { peaks?: number[] }) {
  const max = Math.max(0.025, ...(peaks || []))
  return (
    <svg viewBox="0 0 640 66" preserveAspectRatio="none" aria-hidden="true">
      <path d="M0 33 H640" stroke="currentColor" opacity=".35" />
      {peaks?.map((v, i) => {
        const h = Math.max(1, (v / max) * 56)
        return <rect key={i} x={i * 4} y={33 - h / 2} width="2.7" height={h} rx="1" fill="currentColor" />
      })}
    </svg>
  )
}
export default function AudioStudio({ projectId }: { projectId: string }) {
  const { t, locale } = useLocale()
  const [lib, setLib] = useState<Library | null>(null),
    [mode, setMode] = useState<Mode>('edit')
  const [layers, setLayers] = useState<Layer[]>([]),
    [solo, setSolo] = useState<string | null>(null)
  const [audioId, setAudioId] = useState(''),
    [videoId, setVideoId] = useState('')
  const [name, setName] = useState(''),
    [duration, setDuration] = useState(0),
    [videoDuration, setVideoDuration] = useState(0)
  const [start, setStart] = useState(0),
    [end, setEnd] = useState(4),
    [prompt, setPrompt] = useState(''),
    [stemPrompt, setStemPrompt] = useState('')
  const [language, setLanguage] = useState<(typeof languages)[number]>('en'),
    [terms, setTerms] = useState(''),
    [srt, setSrt] = useState('')
  const [receipt, setReceipt] = useState<Receipt | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const [pending, setPending] = useState('')
  const [voiceRefs, setVoiceRefs] = useState<string[]>([])
  const [videoTime, setVideoTime] = useState(0)
  const videoEl = useRef<HTMLVideoElement>(null),
    generation = useRef(0)
  const player = useMixPlayer(layers, duration, solo)
  const path = endpoint + '?projectId=' + encodeURIComponent(projectId)
  const storageKey = 'makaron:audio-request:' + projectId
  const modeVideo = mode === 'sound' || mode === 'dub',
    audio = lib?.audio.find((a) => a.id === audioId),
    video = lib?.videos.find((a) => a.id === videoId)
  const reload = async () => {
    const data: Library = await decode(await fetch(path, { cache: 'no-store' }))
    setLib(data)
    return data
  }
  function fromAudio(a: Asset, data: Library) {
    const group =
      a.group && a.tags?.includes(SEPARATE)
        ? data.audio.filter((v) => v.group === a.group).sort((x, y) => Number(x.id) - Number(y.id))
        : [a]
    setLayers(
      group.map((v) => ({
        url: v.url,
        title: v.title,
        gain: 1,
        locked: v.tags?.split(',').includes('speaker'),
      })),
    )
    setSolo(null)
    setDuration(a.duration)
    setName(a.title)
    setAudioId(a.id)
  }
  function fromVideo(a: Asset, at?: number) {
    setVideoId(a.id)
    setVideoDuration(a.duration)
    const min = a.range?.start_sec ?? 0,
      max = a.range?.end_sec ?? a.duration
    const begin = Math.max(min, Math.min(at ?? min, Math.max(min, max - 4)))
    setStart(begin)
    setEnd(Math.min(max, begin + 6))
    if (videoEl.current) videoEl.current.currentTime = begin
  }
  function restore(job: Job, data = lib) {
    const q = job.request
    if (q.model !== LOCAL_MIX) {
      if (q.model === VIDEO_DUB || q.model === VIDEO_SOUND) {
        setMode(q.model === VIDEO_DUB ? 'dub' : 'sound')
        const a = data?.videos.find((x) => x.url === q.video_urls[0])
        if (a) fromVideo(a)
        if (q.model === VIDEO_SOUND) {
          setPrompt(q.prompt)
          setVoiceRefs(q.audio_urls || [])
          if (q.source_range) {
            setStart(q.source_range.start)
            setEnd(q.source_range.end)
          }
        } else {
          setLanguage(q.target_language)
          setTerms(q.glossaries?.map((g) => g.source + ' = ' + g.target).join('\n') || '')
          setSrt(q.custom_subtitle_url || '')
        }
      } else if (q.model === SEPARATE) {
        setMode('separate')
        const a = data?.audio.find((x) => x.url === q.audio_urls[0])
        if (a) setAudioId(a.id)
        else if (data) {
          const source = {
            id: q.audio_urls[0],
            url: q.audio_urls[0],
            title: q.title || t('audioStudio.source'),
            duration: job.result?.tracks?.[0]?.duration || 0,
          }
          setLib({ ...data, audio: [source, ...data.audio] })
          setAudioId(source.id)
        }
        setStemPrompt(q.prompt)
      }
      setReceipt(job.result ? { ...job.result, requestId: job.request_id, status: job.status } : null)
      return
    }
    setMode('edit')
    setName(q.title)
    setDuration(q.duration_seconds)
    setLayers(q.layers.map((l) => ({ ...l, title: l.title || t('audioStudio.openAudio') })))
    setSolo(null)
    setReceipt(job.result ? { ...job.result, requestId: job.request_id, status: job.status } : null)
  }
  useEffect(() => {
    let alive = true
    const query = new URLSearchParams(location.search)
    decodePromise().catch((e) => {
      if (alive) setError(e.message)
    })
    async function decodePromise() {
      const data: Library = await decode(await fetch(path, { cache: 'no-store' }))
      if (!alive) return
      setLib(data)
      const initial = query.get('mode')
      if (isMode(initial)) setMode(initial)
      const a = data.audio.find((x) => x.id === query.get('track')) || data.audio[0]
      if (a) fromAudio(a, data)
      const v = data.videos.find((x) => x.id === query.get('asset')) || data.videos[0]
      if (v) fromVideo(v, (v.range?.start_sec ?? 0) + (Number(query.get('start')) || 0))
      const saved =
        data.jobs.find((j) => j.request_id === query.get('version')) ??
        (initial === 'edit' || !initial
          ? data.jobs.find(
              (j) =>
                j.request.model === LOCAL_MIX &&
                j.status === 'completed' &&
                (!query.has('track') || String(j.result?.firstTrackIndex) === query.get('track')),
            )
          : undefined)
      if (saved) restore(saved, data)
      const id = localStorage.getItem(storageKey)
      if (id) setPending(id)
    }
    return () => {
      alive = false
      generation.current++
    }
    // Initialize once per project. Saved versions keep their original user-authored names.
  }, [path])
  const changeMode = (next: Mode) => {
    setMode(next)
    player.stop()
    setError('')
    setReceipt(null)
    const url = new URL(location.href)
    url.searchParams.set('mode', next)
    url.searchParams.delete('version')
    history.replaceState(null, '', url)
  }
  const update = (i: number, v: Partial<Layer>) =>
    setLayers((old) => old.map((l, j) => (i === j ? { ...l, ...v } : l)))
  function importAudio(url: string, title: string, seconds: number) {
    const asset = { id: url, url, title, duration: seconds }
    setLib((old) => (old ? { ...old, audio: [asset, ...old.audio] } : old))
    if (mode === 'edit') {
      setLayers((old) => [...old, { url, title, gain: 1 }])
      if (!duration) setDuration(seconds)
    } else setAudioId(url)
  }
  function request(): Seed15Request {
    if (mode === 'edit')
      return {
        model: LOCAL_MIX,
        title: name.trim() || t('audioStudio.untitled'),
        layers,
        duration_seconds: duration,
      }
    if (mode === 'separate')
      return {
        model: SEPARATE,
        audio_urls: [audio!.url],
        title: audio!.title,
        prompt: stemPrompt || t('audioStudio.stemPrompt'),
        format: 'wav',
        sample_rate: 48000,
      }
    if (mode === 'sound')
      return {
        model: VIDEO_SOUND,
        video_urls: [video!.url],
        source_range: { start, end },
        ...(voiceRefs.length ? { audio_urls: voiceRefs } : {}),
        prompt,
        format: 'wav',
        sample_rate: 48000,
        return_video: true,
      }
    const glossaries = terms
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const at = line.indexOf('=')
        if (at < 1 || !line.slice(at + 1).trim()) throw Error(t('audioStudio.termHint'))
        return { source: line.slice(0, at).trim(), target: line.slice(at + 1).trim() }
      })
    return {
      model: VIDEO_DUB,
      video_urls: [video!.url],
      target_language: language,
      format: 'wav',
      return_video: true,
      subtitles: true,
      source_subtitles: true,
      ...(srt.trim() ? { custom_subtitle_url: srt.trim() } : { glossaries }),
    }
  }
  async function run(existing?: string) {
    if (busy) return
    const token = ++generation.current
    setError('')
    setBusy(true)
    player.stop()
    try {
      const id = existing || crypto.randomUUID(),
        q = existing ? null : request()
      localStorage.setItem(storageKey, id)
      setPending(id)
      let r: Receipt = await decode(
        await (existing
          ? fetch(path + '&requestId=' + id)
          : fetch(endpoint, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ projectId, requestId: id, request: q }),
            })),
      )
      while (token === generation.current && r.status === 'processing') {
        setReceipt(r)
        await new Promise((done) => setTimeout(done, 2800))
        if (token !== generation.current) return
        r = await decode(await fetch(path + '&requestId=' + id, { cache: 'no-store' }))
      }
      if (token !== generation.current) return
      setReceipt(r)
      if (r.status === 'submitting') {
        setError(r.message || t('audioStudio.working'))
        return
      }
      localStorage.removeItem(storageKey)
      setPending('')
      if (r.status !== 'completed') throw Error(r.message || t('audioStudio.failed'))
      const data = await reload()
      if (q?.model === SEPARATE) {
        const a = data.audio.find((x) => x.id === String(r.firstTrackIndex))
        if (a) {
          fromAudio(a, data)
          setMode('edit')
        }
      }
      if (q?.model === LOCAL_MIX) {
        const url = new URL(location.href)
        url.searchParams.set('version', id)
        history.replaceState(null, '', url)
      }
    } catch (e) {
      if (e instanceof Error && e.message === 'Audio job not found.') {
        localStorage.removeItem(storageKey)
        setPending('')
      }
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (token === generation.current) setBusy(false)
    }
  }
  const min = video?.range?.start_sec ?? 0,
    max = video?.range?.end_sec ?? videoDuration
  const ok =
    mode === 'edit'
      ? duration > 0 && duration <= 360 && layers.some((l) => l.gain > 0)
      : mode === 'separate'
        ? !!audio
        : !!video &&
          (mode === 'dub' || (prompt.trim() && end - start >= 4 && end - start <= 360 && end <= max + 0.025))
  const currentModel = { edit: LOCAL_MIX, separate: SEPARATE, sound: VIDEO_SOUND, dub: VIDEO_DUB }[mode]
  const versions = lib?.jobs.filter((j) => j.request.model === currentModel && j.status === 'completed') || []
  const setBoundary = (a: boolean, n: number) => {
    if (!Number.isFinite(n)) return
    const value = Math.max(min, Math.min(max, n))
    if (a) setStart(value)
    else setEnd(value)
    if (videoEl.current) videoEl.current.currentTime = value
  }
  return (
    <main className={s.studio}>
      <header className={s.head}>
        <a href={'/projects/' + projectId} aria-label={t('audioStudio.project')}>
          <ArrowLeft size={17} />
        </a>
        <b>{brand}</b>
        <span>/</span>
        <span>{lib?.title || t('audioStudio.project')}</span>
      </header>
      <div className={s.shell}>
        <div className={s.heading}>
          <div className={s.logo}>
            <AudioWaveform size={28} />
          </div>
          <h1>{t('audioStudio.studio')}</h1>
        </div>
        <nav className={s.tabs}>
          {modes.map(([m, Icon]) => (
            <button key={m} disabled={busy} aria-pressed={mode === m} onClick={() => changeMode(m)}>
              <Icon size={16} />
              {t(`audioStudio.${m}` as const)}
            </button>
          ))}
        </nav>
        <div className={s.grid}>
          <section className={s.panel}>
            <div className={s.panelhead}>
              <h2>{mode === 'edit' ? t('audioStudio.tracks') : t('audioStudio.source')}</h2>
              <span>{mode === 'edit' ? mixFormat : modeVideo ? videoFormats : audioFormats}</span>
            </div>
            {mode === 'edit' ? (
              <>
                <div className={s.ruler}>
                  {Array.from({ length: 6 }, (_, i) => (
                    <span key={i}>{clock((i * duration) / 5)}</span>
                  ))}
                </div>
                {!layers.length && <p>{t('audioStudio.empty')}</p>}
                {layers.map((l, i) => (
                  <article key={l.url} className={s.track} data-tone={i % 4} data-muted={l.gain === 0}>
                    <div className={s.trackhead}>
                      <span className={s.badge}>
                        {l.locked ? (
                          <Mic2 size={16} />
                        ) : i % 3 === 2 ? (
                          <Music2 size={16} />
                        ) : (
                          <AudioLines size={16} />
                        )}
                      </span>
                      <div className={s.tracktitle}>
                        <strong>{l.title}</strong>
                        <small>
                          {l.locked
                            ? t('audioStudio.locked')
                            : t('audioStudio.gain') + ' ' + Math.round(l.gain * 100) + '%'}
                        </small>
                      </div>
                      <button
                        title={t('audioStudio.solo')}
                        aria-label={t('audioStudio.solo') + ' ' + l.title}
                        aria-pressed={solo === l.url}
                        onClick={() => setSolo(solo === l.url ? null : l.url)}
                      >
                        <Headphones size={15} />
                      </button>
                      <button
                        disabled={l.locked}
                        title={t('audioStudio.mute')}
                        aria-label={t('audioStudio.mute') + ' ' + l.title}
                        aria-pressed={!l.gain}
                        onClick={() => update(i, { gain: l.gain ? 0 : 1 })}
                      >
                        {l.gain ? <Volume2 size={15} /> : <VolumeX size={15} />}
                      </button>
                      <button
                        title={t('audioStudio.lock')}
                        aria-label={t('audioStudio.lock') + ' ' + l.title}
                        aria-pressed={!!l.locked}
                        onClick={() => update(i, { locked: !l.locked, gain: l.locked ? l.gain : 1 })}
                      >
                        {l.locked ? <LockKeyhole size={14} /> : <UnlockKeyhole size={14} />}
                      </button>
                      <button
                        disabled={l.locked}
                        aria-label={t('audioStudio.remove') + ' ' + l.title}
                        onClick={() => setLayers(layers.filter((v) => v !== l))}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                    <div className={s.wave}>
                      <Wave peaks={player.waves[l.url]} />
                      {player.playing && <i style={{ left: (100 * player.position) / duration + '%' }} />}
                    </div>
                    <input
                      className={s.level}
                      aria-label={t('audioStudio.gain') + ' ' + l.title}
                      type="range"
                      min="0"
                      max="2"
                      step=".01"
                      value={l.gain}
                      disabled={l.locked}
                      onChange={(e) => update(i, { gain: Number(e.target.value) })}
                    />
                  </article>
                ))}
                <label className={s.add}>
                  {t('audioStudio.add')}
                  <select
                    value=""
                    disabled={layers.length >= 8}
                    onChange={(e) => {
                      const a = lib?.audio.find((v) => v.id === e.target.value)
                      if (!a) return
                      setLayers([...layers, { url: a.url, title: a.title, gain: 1 }])
                      if (!duration) setDuration(a.duration)
                    }}
                  >
                    <option value="">{t('audioStudio.choose')}</option>
                    {lib?.audio
                      .filter((a) => !layers.some((l) => l.url === a.url))
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.title}
                        </option>
                      ))}
                  </select>
                </label>
                <AudioFilePicker
                  projectId={projectId}
                  onFile={importAudio}
                  onError={setError}
                  disabled={layers.length >= 8 || busy}
                />
                <div className={s.transport}>
                  <button
                    disabled={!layers.some((l) => l.gain > 0)}
                    onClick={player.playing ? player.stop : player.play}
                  >
                    {player.playing ? <Square size={14} /> : <Play size={14} />}{' '}
                    {t(player.playing ? 'audioStudio.stop' : 'audioStudio.play')}
                  </button>
                  <code>
                    {clock(player.position)} / {clock(duration)}
                  </code>
                </div>
              </>
            ) : (
              <>
                <select
                  aria-label={t('audioStudio.source')}
                  value={modeVideo ? videoId : audioId}
                  onChange={(e) => {
                    const a = (modeVideo ? lib?.videos : lib?.audio)?.find((x) => x.id === e.target.value)
                    if (a) {
                      if (modeVideo) fromVideo(a)
                      else setAudioId(a.id)
                    }
                  }}
                >
                  {(modeVideo ? lib?.videos : lib?.audio)?.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.title || a.id}
                    </option>
                  ))}
                </select>
                {modeVideo ? (
                  video ? (
                    <video
                      className={s.video}
                      key={video.url}
                      ref={videoEl}
                      onTimeUpdate={(e) => setVideoTime(e.currentTarget.currentTime)}
                      src={video.url}
                      controls
                      playsInline
                      preload="auto"
                      onLoadedMetadata={(e) => {
                        const el = e.currentTarget
                        setVideoDuration(el.duration)
                        el.currentTime = start
                        if (!end) setEnd(Math.min(el.duration, start + 6))
                      }}
                    />
                  ) : (
                    <p>{t('audioStudio.emptyVideo')}</p>
                  )
                ) : (
                  audio && <audio className={s.audio} controls src={audio.url} />
                )}
                {mode === 'separate' && (
                  <AudioFilePicker
                    projectId={projectId}
                    onFile={importAudio}
                    onError={setError}
                    disabled={busy}
                  />
                )}
                {mode === 'sound' && (
                  <>
                    <h3>{t('audioStudio.range')}</h3>
                    {video && max > min && (
                      <div className={s.filmstrip}>
                        <VideoRetakeTimeline
                          url={video.url}
                          duration={max - min}
                          range={{ start: start - min, end: end - min }}
                          sourceOffset={min}
                          minRange={4}
                          maxRange={360}
                          currentTime={videoTime - min}
                          onChange={(r) => {
                            setStart(r.start + min)
                            setEnd(r.end + min)
                          }}
                          onSeek={(n) => {
                            if (videoEl.current) {
                              videoEl.current.pause()
                              videoEl.current.currentTime = min + n
                            }
                          }}
                        />
                      </div>
                    )}
                    <div className={s.boundaries}>
                      {([true, false] as const).map((a) => (
                        <label key={String(a)}>
                          {t(a ? 'audioStudio.start' : 'audioStudio.end')}
                          <input
                            type="number"
                            step=".01"
                            min={min}
                            max={max}
                            value={a ? start : end}
                            onChange={(e) => setBoundary(a, Number(e.target.value))}
                          />
                          <input
                            type="range"
                            aria-label={t(a ? 'audioStudio.start' : 'audioStudio.end')}
                            min={min}
                            max={max}
                            step=".05"
                            value={a ? start : end}
                            onChange={(e) => setBoundary(a, Number(e.target.value))}
                          />
                        </label>
                      ))}
                    </div>
                    <p>{t('audioStudio.rangeHint')}</p>
                    <label>
                      {t('audioStudio.voiceRef')}
                      <select
                        value=""
                        disabled={voiceRefs.length >= 6}
                        onChange={(e) => setVoiceRefs([...voiceRefs, e.target.value])}
                      >
                        <option value="">{t('audioStudio.choose')}</option>
                        {lib?.audio
                          .filter((a) => a.duration >= 2 && a.duration <= 30 && !voiceRefs.includes(a.url))
                          .map((a) => (
                            <option key={a.id} value={a.url}>
                              {a.title}
                            </option>
                          ))}
                      </select>
                    </label>
                    {voiceRefs.map((url, i) => (
                      <button key={url} onClick={() => setVoiceRefs(voiceRefs.filter((v) => v !== url))}>
                        {i + 1} · {lib?.audio.find((a) => a.url === url)?.title || t('audioStudio.voiceRef')}{' '}
                        ×
                      </button>
                    ))}
                  </>
                )}
              </>
            )}
          </section>
          <aside>
            <section className={s.panel}>
              <div className={s.panelhead}>
                <h2>{t('audioStudio.export')}</h2>
                <SlidersHorizontal size={17} />
              </div>
              {mode === 'edit' ? (
                <>
                  <label>
                    {t('audioStudio.name')}
                    <input value={name} maxLength={250} onChange={(e) => setName(e.target.value)} />
                  </label>
                  <label>
                    {t('audioStudio.duration')}
                    <input
                      type="number"
                      min=".01"
                      max="360"
                      step=".01"
                      value={duration}
                      onChange={(e) => setDuration(Number(e.target.value))}
                    />
                  </label>
                </>
              ) : mode === 'dub' ? (
                <>
                  <label>
                    {t('audioStudio.language')}
                    <select value={language} onChange={(e) => setLanguage(e.target.value as typeof language)}>
                      {languages.map((l) => (
                        <option key={l} value={l}>
                          {new Intl.DisplayNames([locale], { type: 'language' }).of(l)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    {t('audioStudio.terms')}
                    <textarea
                      disabled={!!srt}
                      value={terms}
                      onChange={(e) => setTerms(e.target.value)}
                      placeholder={t('audioStudio.termHint')}
                    />
                  </label>
                  <label>
                    {t('audioStudio.srt')}
                    <input
                      type="url"
                      disabled={!!terms}
                      value={srt}
                      onChange={(e) => setSrt(e.target.value)}
                    />
                  </label>
                  <AudioFilePicker
                    projectId={projectId}
                    subtitle
                    disabled={!!terms || busy}
                    onError={setError}
                    onFile={(url) => setSrt(url)}
                  />
                </>
              ) : (
                <label>
                  {t('audioStudio.prompt')}
                  <textarea
                    rows={6}
                    value={mode === 'separate' ? stemPrompt || t('audioStudio.stemPrompt') : prompt}
                    onChange={(e) =>
                      mode === 'separate' ? setStemPrompt(e.target.value) : setPrompt(e.target.value)
                    }
                    placeholder={t('audioStudio.speechHint')}
                  />
                </label>
              )}
              <p>
                {t(
                  mode === 'edit'
                    ? 'audioStudio.free'
                    : mode === 'separate'
                      ? 'audioStudio.chargeSplit'
                      : 'audioStudio.chargeVideo',
                )}
              </p>
              <button className={s.primary} disabled={busy || !ok || !!pending} onClick={() => run()}>
                {mode === 'edit' ? <Save size={16} /> : <AudioWaveform size={16} />}{' '}
                {t(
                  busy
                    ? 'audioStudio.working'
                    : mode === 'edit'
                      ? 'audioStudio.save'
                      : mode === 'separate'
                        ? 'audioStudio.split'
                        : 'audioStudio.submit',
                )}
              </button>
              {pending && !busy && <button onClick={() => run(pending)}>{t('audioStudio.pending')}</button>}
              {(error || player.error) && (
                <p role="alert" className={s.error}>
                  {error || player.error}
                </p>
              )}
              {receipt?.status === 'completed' && (
                <div className={s.results}>
                  <h3>
                    <Check size={15} />
                    {t('audioStudio.done')}
                  </h3>
                  {receipt.tracks?.map((v, i) => (
                    <div key={v.audioUrl}>
                      <a href={v.audioUrl} target="_blank" rel="noreferrer">
                        <Download size={14} />
                        {v.title || t('audioStudio.openAudio') + ' ' + (i + 1)}
                      </a>
                      {v.videoUrl && (
                        <a href={v.videoUrl} target="_blank" rel="noreferrer">
                          {t('audioStudio.openVideo')}
                        </a>
                      )}
                      {v.subtitles?.map((sub) => (
                        <a key={sub.url} href={sub.url} target="_blank" rel="noreferrer">
                          {t(sub.language === 'source' ? 'audioStudio.sourceSub' : 'audioStudio.targetSub')} ·{' '}
                          {sub.format.toUpperCase()}
                        </a>
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </section>
            {
              <section className={s.panel}>
                <h2>{t('audioStudio.versions')}</h2>
                {versions.length ? (
                  versions.map((j) => (
                    <button
                      key={j.request_id}
                      className={s.version}
                      onClick={() => {
                        restore(j)
                        const u = new URL(location.href)
                        u.searchParams.set('version', j.request_id)
                        history.replaceState(null, '', u)
                      }}
                    >
                      <Layers3 size={15} />
                      {j.request.title || j.result?.tracks?.[0]?.title || t(`audioStudio.${mode}` as const)}
                    </button>
                  ))
                ) : (
                  <p>{t('audioStudio.noVersions')}</p>
                )}
              </section>
            }
          </aside>
        </div>
      </div>
    </main>
  )
}
