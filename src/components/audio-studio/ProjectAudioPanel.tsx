'use client'
import { useEffect, useRef, useState } from 'react'
import {
  X,
  AudioLines,
  AudioWaveform,
  Check,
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
import { LOCAL_MIX, SEPARATE, type Seed15Request } from '@/lib/seed-audio15-contract'
import { useMixPlayer, type Layer } from './useMixPlayer'
import AudioFilePicker from './AudioFilePicker'
import s from './AudioStudio.module.css'

export type AudioEditMode = 'edit' | 'separate'
type Asset = {
  id: string
  url: string
  title: string
  duration: number
  group?: string
  tags?: string
}
type Output = {
  audioUrl: string
  title: string
  duration: number
}
export type AudioEditReceipt = {
  requestId: string
  status: string
  message?: string
  tracks?: Output[]
  credits?: number
  firstTrackIndex?: number
}
type Job = { request_id: string; request: Seed15Request; status: string; result: AudioEditReceipt | null }
type Library = { title: string; audio: Asset[]; jobs: Job[] }
// i18n-ignore: media format identifiers.
const mixFormat = 'WAV · 48 kHz',
  audioFormats = 'WAV / MP3'
export type AudioPanelTarget = {
  mode: AudioEditMode
  trackId?: string
  trackUrl?: string
  version?: string
}
export type AudioEditSaved = (result: AudioEditReceipt) => void
const endpoint = '/api/audio/seed-1.5'
const clock = (n: number) => Math.floor(n / 60) + ':' + (n % 60).toFixed(2).padStart(5, '0')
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
export default function ProjectAudioPanel({
  projectId,
  target,
  onClose,
  onSaved,
}: {
  projectId: string
  target: AudioPanelTarget
  onClose: () => void
  onSaved?: AudioEditSaved
}) {
  const { t } = useLocale()
  const [lib, setLib] = useState<Library | null>(null),
    [mode, setMode] = useState<AudioEditMode>(target.mode)
  const [layers, setLayers] = useState<Layer[]>([]),
    [solo, setSolo] = useState<string | null>(null)
  const [audioId, setAudioId] = useState('')
  const [name, setName] = useState('')
  const [duration, setDuration] = useState(0)
  const [stemPrompt, setStemPrompt] = useState('')
  const [receipt, setReceipt] = useState<AudioEditReceipt | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const [pending, setPending] = useState('')
  const generation = useRef(0)
  const player = useMixPlayer(layers, duration, solo)
  const path = endpoint + '?projectId=' + encodeURIComponent(projectId)
  const storageKey = ['makaron:audio-request', projectId, target.trackId || 'gui'].join(':')
  const audio = lib?.audio.find((a) => a.id === audioId)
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
  function restore(job: Job, data = lib) {
    const q = job.request
    if (q.model !== LOCAL_MIX) {
      if (q.model === SEPARATE) {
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

    decodePromise().catch((e) => {
      if (alive) setError(e.status === 401 ? t('audioStudio.loginRequired') : e.message)
    })
    async function decodePromise() {
      const data: Library = await decode(await fetch(path, { cache: 'no-store' }))
      if (!alive) return
      setLib(data)
      const initial = target.mode
      const a = target.trackUrl
        ? (data.audio.find((x) => x.url === target.trackUrl) ??
          data.audio.find((x) => x.id === target.trackId))
        : target.trackId
          ? data.audio.find((x) => x.id === target.trackId)
          : data.audio[0]
      if (a) fromAudio(a, data)
      const saved =
        data.jobs.find((j) => j.request_id === target.version) ??
        (initial === 'edit'
          ? data.jobs.find(
              (j) =>
                j.request.model === LOCAL_MIX &&
                j.status === 'completed' &&
                (!target.trackId || String(j.result?.firstTrackIndex) === target.trackId),
            )
          : undefined)
      if (saved) {
        restore(saved, data)
        if (saved.result?.firstTrackIndex != null) setAudioId(String(saved.result.firstTrackIndex))
      }
      const id = localStorage.getItem(storageKey)
      if (id) setPending(id)
    }
    return () => {
      alive = false
      generation.current++
    }
    // Initialize once per project. Saved versions keep their original user-authored names.
  }, [path])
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
    return {
      model: SEPARATE,
      audio_urls: [audio!.url],
      title: audio!.title,
      prompt: stemPrompt || t('audioStudio.stemPrompt'),
      format: 'wav',
      sample_rate: 48000,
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
      let r: AudioEditReceipt = await decode(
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
      onSaved?.(r)
      if ((q ?? data.jobs.find((job) => job.request_id === id)?.request)?.model === SEPARATE) {
        const a = data.audio.find((x) => x.id === String(r.firstTrackIndex))
        if (a) {
          fromAudio(a, data)
          setMode('edit')
        }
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
  const ok = mode === 'edit' ? duration > 0 && duration <= 360 && layers.some((l) => l.gain > 0) : !!audio
  const currentModel = mode === 'edit' ? LOCAL_MIX : SEPARATE
  const versions =
    lib?.jobs.filter(
      (j) =>
        j.request.model === currentModel &&
        j.status === 'completed' &&
        (!target.trackId ||
          (mode === 'separate'
            ? j.request.model === SEPARATE && j.request.audio_urls[0] === audio?.url
            : String(j.result?.firstTrackIndex) === target.trackId)),
    ) || []
  return (
    <section
      className={s.studio}
      data-testid="project-audio-panel"
      data-mode={mode}
      aria-label={t(`audioStudio.${mode}` as const)}
    >
      <div className={s.panelhead}>
        <h2>
          <AudioWaveform size={15} /> {t(`audioStudio.${mode}` as const)}
        </h2>
        <div>
          <button
            onClick={() => {
              setMode(mode === 'edit' ? 'separate' : 'edit')
              setReceipt(null)
              player.stop()
            }}
            disabled={busy}
          >
            {t(mode === 'edit' ? 'audioStudio.separate' : 'audioStudio.edit')}
          </button>
          <button aria-label={t('billing.close')} onClick={onClose}>
            <X size={16} />
          </button>
        </div>
      </div>
      <div className={s.grid}>
        <section className={s.panel}>
          <div className={s.panelhead}>
            <h2>{mode === 'edit' ? t('audioStudio.tracks') : t('audioStudio.source')}</h2>
            <span>{mode === 'edit' ? mixFormat : audioFormats}</span>
          </div>
          {mode === 'edit' ? (
            <>
              {!target.trackId && (
                <select
                  aria-label={t('audioStudio.source')}
                  value={audioId}
                  onChange={(e) => {
                    const a = lib?.audio.find((v) => v.id === e.target.value)
                    if (a && lib) {
                      fromAudio(a, lib)
                      const j = lib.jobs.find(
                        (x) => x.request.model === LOCAL_MIX && x.result?.firstTrackIndex === Number(a.id),
                      )
                      if (j) restore(j, lib)
                    }
                  }}
                >
                  {lib?.audio.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.title}
                    </option>
                  ))}
                </select>
              )}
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
              {target.trackId ? (
                <strong>{audio?.title}</strong>
              ) : (
                <select
                  aria-label={t('audioStudio.source')}
                  value={audioId}
                  onChange={(e) => setAudioId(e.target.value)}
                >
                  {lib?.audio.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.title}
                    </option>
                  ))}
                </select>
              )}
              {audio && <audio className={s.audio} controls src={audio.url} />}
              {mode === 'separate' && !target.trackId && (
                <AudioFilePicker
                  projectId={projectId}
                  onFile={importAudio}
                  onError={setError}
                  disabled={busy}
                />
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
            ) : (
              <label>
                {t('audioStudio.prompt')}
                <textarea
                  rows={3}
                  value={stemPrompt || t('audioStudio.stemPrompt')}
                  onChange={(e) => setStemPrompt(e.target.value)}
                />
              </label>
            )}
            <p>{t(mode === 'edit' ? 'audioStudio.free' : 'audioStudio.chargeSplit')}</p>
            <button className={s.primary} disabled={busy || !ok || !!pending} onClick={() => run()}>
              {mode === 'edit' ? <Save size={16} /> : <AudioWaveform size={16} />}{' '}
              {t(busy ? 'audioStudio.working' : mode === 'edit' ? 'audioStudio.save' : 'audioStudio.split')}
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
                  </div>
                ))}
              </div>
            )}
          </section>
          <details className={s.panel}>
            <summary>{t('audioStudio.versions')}</summary>
            {versions.length ? (
              versions.map((j) => (
                <button key={j.request_id} className={s.version} onClick={() => restore(j)}>
                  <Layers3 size={15} />
                  {j.request.title || j.result?.tracks?.[0]?.title || t(`audioStudio.${mode}` as const)}
                </button>
              ))
            ) : (
              <p>{t('audioStudio.noVersions')}</p>
            )}
          </details>
        </aside>
      </div>
    </section>
  )
}
