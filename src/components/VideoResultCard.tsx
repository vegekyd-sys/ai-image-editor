'use client';

import { AudioWaveform } from 'lucide-react';
import { useState, useEffect, useRef } from 'react';
import { ProjectAnimation } from '@/types';
import { useLocale } from '@/lib/i18n';
import PillCarousel from '@/components/PillCarousel';
import { getModelInfo } from '@/lib/model-registry';
import type { TranslationKey } from '@/lib/locales/zh';

function ElapsedTimer({ since }: { since: string }) {
  const sinceMs = new Date(since || undefined as unknown as string).getTime();
  const validSince = isNaN(sinceMs) ? Date.now() : sinceMs;
  const [elapsed, setElapsed] = useState(() => Math.max(0, Math.floor((Date.now() - validSince) / 1000)));

  useEffect(() => {
    const t = setInterval(() => {
      setElapsed(Math.max(0, Math.floor((Date.now() - validSince) / 1000)));
    }, 1000);
    return () => clearInterval(t);
  }, [since]);

  const mins = Math.floor(elapsed / 60);
  const secs = elapsed % 60;
  return <span>{mins}:{secs.toString().padStart(2, '0')}</span>;
}

interface VideoResultCardProps {
  animations: ProjectAnimation[];
  selectedVideoId: string | null;
  onSelectVideo: (id: string) => void;
  onCreateNew: () => void;
  onAbandon: (taskId: string) => void;
  onRetry?: (anim: ProjectAnimation) => void;
  onRetake?: (anim: ProjectAnimation, time: number) => void;
  retakeActive?: boolean;
  soundActive?: boolean;
  onSound?: (anim: ProjectAnimation, time: number) => void;
  onSeek?: (time: number) => void;
  onViewDetail: (anim: ProjectAnimation) => void;
  currentTime?: number;
  currentDuration?: number;
  sourceOffset?: number;
  isDesktop?: boolean;
}

export default function VideoResultCard({
  animations, selectedVideoId, onSelectVideo, onAbandon, onRetake, retakeActive = false, soundActive = false, onSound, onViewDetail, currentTime = 0, currentDuration = 0, isDesktop,
}: VideoResultCardProps) {
  const { t } = useLocale();

  function videoTitle(prompt: string, index: number): string {
    if (!prompt.trim()) return t('video.title', index + 1);
    const firstLine = prompt.split('\n').find(l => l.trim())?.trim() || '';
    const clean = firstLine.replace(/^[#*\->]+\s*/, '').replace(/<<<[^>]*>>>/g, '').trim();
    if (!clean) return t('video.title', index + 1);
    return clean.length > 14 ? clean.slice(0, 13) + '…' : clean;
  }

  function videoModelLabel(model?: string | null): string {
    if (!model || model === 'upload') return '';
    const modelInfo = getModelInfo(model);
    return modelInfo ? t(modelInfo.nameKey as TranslationKey) : model;
  }

  function isSourceUpload(anim: ProjectAnimation): boolean {
    return anim.videoModel === 'upload'
      && !anim.taskId
      && !anim.prompt.trim()
      && (!anim.snapshotUrls || anim.snapshotUrls.length === 0);
  }

  const completed = animations.filter(a => a.status === 'completed' && a.videoUrl);
  const processing = animations.filter(a => a.status === 'processing');
  const failed = animations.filter(a => a.status === 'failed' || a.status === 'abandoned');
  const abandoned: ProjectAnimation[] = [];
  const all = [...processing, ...completed, ...failed, ...abandoned];

  const thumbSize = isDesktop ? 64 : 72;
  const soundAvailable = !currentDuration || currentDuration >= 4;
  const cardWidth = isDesktop ? 176 : 200;
  const detailWidth = isDesktop ? 40 : 44;
  const retakeAnim = all.find(a => a.id === selectedVideoId && a.status === 'completed' && !!a.videoUrl);
  const allSourceUploads = all.length > 0 && all.every(isSourceUpload);

  const selectedPillRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    selectedPillRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
  }, [selectedVideoId]);

  const toolbar = (
    <span className={`text-white/20 tracking-wide font-medium ${isDesktop ? 'text-[10px]' : 'text-[11px]'}`}>
      {allSourceUploads ? t('video.sourceCount', all.length) : t('video.count', all.length)}
    </span>
  );

  function formatTime(seconds: number) {
    if (!seconds || !isFinite(seconds)) return '0:00';
    const mins = Math.floor(seconds / 60);
    return `${mins}:${Math.floor(seconds % 60).toString().padStart(2, '0')}`;
  }

  function clampTime(seconds: number) {
    if (!isFinite(seconds)) return 0;
    const max = currentDuration && isFinite(currentDuration) ? currentDuration : seconds;
    return Math.max(0, Math.min(max, seconds));
  }

  return (
    <>
      <style>{`
        @keyframes spin {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }
      `}</style>
      <PillCarousel toolbar={retakeActive ? <span className="text-[11px] text-white/35">{t('video.retakeSelectionHint')}</span> : toolbar} isDesktop={isDesktop}>
        {all.map((anim, idx) => {
          const isSelected = anim.id === selectedVideoId;
          const isCompleted = anim.status === 'completed' && !!anim.videoUrl;
          const isProcessing = anim.status === 'processing';
          const isFailed = anim.status === 'failed';
          const sourceUpload = isSourceUpload(anim);
          const thumbUrl = anim.imageUrl;
          const title = sourceUpload ? t('video.sourceTitle', idx + 1) : videoTitle(anim.prompt, idx);

          const modelLabel = videoModelLabel(anim.videoModel);
          const durationLabel = anim.duration ? `${Math.round(anim.duration)}s` : null;
          let statusText: React.ReactNode;
          if (isCompleted) {
            statusText = sourceUpload
              ? (durationLabel ? `${durationLabel} · ${t('video.sourceUploaded')}` : t('video.sourceUploaded'))
              : (durationLabel ? `${durationLabel}${modelLabel ? ` · ${modelLabel}` : ''}` : (modelLabel || t('video.completed')));
          } else if (isProcessing) {
            statusText = <>{t('video.rendering')} · <ElapsedTimer since={anim.createdAt} />{modelLabel ? ` · ${modelLabel}` : ''}</>;
          } else if (isFailed) {
            statusText = <>{t('video.failed')}{modelLabel ? ` · ${modelLabel}` : ''}</>;
          } else {
            statusText = t('video.abandoned');
          }

          return (
            <div
              key={anim.id}
              ref={isSelected ? selectedPillRef : undefined}
              data-makaron-editor-tap-target="true"
              className={`mkr-liquid-pill mkr-liquid-pill-strong flex-shrink-0 flex items-stretch rounded-2xl overflow-hidden border transition-all animate-tip-in ${
                isSelected
                  ? 'mkr-liquid-pill-selected border-fuchsia-500 ring-1 ring-fuchsia-500/50'
                  : 'border-white/10'
              }`}
              style={{ background: isSelected ? 'linear-gradient(145deg, rgba(217,70,239,0.14), rgba(12,12,16,0.46))' : 'linear-gradient(145deg, rgba(217,70,239,0.075), rgba(12,12,16,0.42))' }}
            >
              <button
                data-makaron-editor-tap-target="true"
                onClick={() => { if (isCompleted) onSelectVideo(anim.id); onViewDetail(anim); }}
                className="text-left hover:brightness-110 active:scale-[0.97] overflow-hidden cursor-pointer"
                style={{
                  width: cardWidth,
                  transition: 'filter 0.15s, transform 0.1s',
                  background: 'transparent',
                  border: 'none',
                }}
              >
                <div className="flex">
                  <div
                    className="flex-shrink-0 relative overflow-hidden"
                    style={{ width: thumbSize, height: thumbSize, background: 'rgba(255,255,255,0.045)' }}
                  >
                    {thumbUrl ? (

                      <img src={thumbUrl} alt="" className="w-full h-full object-cover" />
                    ) : (
                      <div className="mkr-liquid-placeholder mkr-liquid-placeholder-passive w-full h-full" />
                    )}
                    {isCompleted && (
                      <div className="absolute inset-0 flex items-center justify-center bg-black/10">
                        <span className="mkr-liquid-inline-play w-7 h-7 rounded-full flex items-center justify-center">
                          <svg width="11" height="11" viewBox="0 0 24 24" fill="rgba(255,255,255,0.82)"><path d="M8 5v14l11-7z" /></svg>
                        </span>
                      </div>
                    )}
                    {isProcessing && (
                      <div className="absolute inset-0 flex items-center justify-center bg-black/50">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#d946ef" strokeWidth="2.5" style={{ animation: 'spin 1s linear infinite' }}>
                          <circle cx="12" cy="12" r="10" strokeOpacity="0.3" />
                          <path d="M4 12a8 8 0 018-8" />
                        </svg>
                      </div>
                    )}
                    {durationLabel && (
                      <div className="mkr-liquid-badge absolute bottom-0.5 right-0.5 rounded text-white/85 leading-none"
                        style={{ fontSize: '0.56rem', padding: '1px 4px' }}
                      >
                        {durationLabel}
                      </div>
                    )}
                  </div>

                  <div className={`flex-1 min-w-0 flex flex-col justify-center ${isDesktop ? 'px-2 py-1.5' : 'px-2.5 py-2'}`}>
                    <div className={`text-white font-semibold leading-tight truncate ${isDesktop ? 'text-[12px]' : 'text-[13px]'}`}>
                      {title}
                    </div>
                    <div className={`text-white/50 leading-snug mt-0.5 truncate ${isDesktop ? 'text-[11px]' : 'text-[11px]'}`}>
                      {statusText}
                    </div>
                  </div>
                </div>
              </button>

              <button
                data-makaron-editor-tap-target="true"
                onClick={() => {
                  if (isProcessing) {
                    if (window.confirm(t('video.confirmAbandon'))) onAbandon(anim.taskId || anim.id);
                    return;
                  }
                  onViewDetail(anim);
                }}
                aria-label={isProcessing ? t('video.cancel') : t('video.detail')}
                className="mkr-liquid-pill mkr-liquid-side-action flex flex-col items-center justify-center overflow-hidden cursor-pointer active:scale-95 hover:brightness-110"
                style={{
                  width: detailWidth,
                  background: 'linear-gradient(135deg, rgba(217,70,239,0.18) 0%, rgba(192,38,211,0.30) 100%)',
                  borderLeft: '1px solid rgba(217,70,239,0.42)',
                  transition: 'transform 0.1s',
                  border: 'none',
                  borderLeftWidth: 1,
                  borderLeftStyle: 'solid',
                  borderLeftColor: 'rgba(217,70,239,0.42)',
                }}
              >
                {isProcessing ? (
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className="text-fuchsia-300/70">
                    <rect x="7" y="7" width="10" height="10" rx="1" />
                  </svg>
                ) : (
                  <svg
                    width="16" height="16" viewBox="0 0 24 24" fill="none"
                    stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
                    className={isSelected ? 'text-fuchsia-200' : 'text-fuchsia-300/70'}
                  >
                    <path d="m9 18 6-6-6-6" />
                  </svg>
                )}
                <span className={`font-semibold ${isDesktop ? 'text-[9px]' : 'text-[10px]'} ${isSelected ? 'text-fuchsia-100/70' : 'text-fuchsia-200/70'}`}>
                  {isProcessing ? t('video.cancel') : t('video.detail')}
                </span>
              </button>
            </div>
          );
        })}

        {all.length === 0 && (
          <div className={`mkr-liquid-placeholder mkr-liquid-placeholder-passive flex-shrink-0 rounded-2xl border border-white/5 flex items-center justify-center text-white/20 ${isDesktop ? 'w-[176px] h-[64px] text-[11px]' : 'w-[200px] h-[72px] text-[12px]'}`}
            style={{ background: 'rgba(255,255,255,0.02)' }}
          >
            {t('video.noVideos')}
          </div>
        )}


        {retakeAnim && ([
          { kind: 'retake', title: t('video.retakeTitle'), active: retakeActive, begin: onRetake },
          { kind: 'sound', title: t('audioStudio.sound'), active: soundActive, begin: onSound },
        ] as const).filter(action => action.begin).map(({ kind, title, active, begin }) => (
          <div
            key={kind}
            data-testid={kind === 'retake' ? 'video-frame-edit-pill' : 'video-audio-pill-sound'}
            data-active={active}
            className={`mkr-liquid-pill mkr-liquid-pill-strong mkr-retake-pill flex-shrink-0 flex items-stretch rounded-2xl overflow-hidden border transition-all animate-tip-in ${active ? 'mkr-liquid-pill-selected border-fuchsia-500 ring-1 ring-fuchsia-500/50' : 'border-white/10'}`}
            style={{
              background: active
                ? 'linear-gradient(145deg, rgba(217,70,239,0.14), rgba(12,12,16,0.46))'
                : 'linear-gradient(145deg, rgba(255,255,255,0.045), rgba(12,12,16,0.42))',
            }}
          >
            <button
              aria-pressed={active}
              disabled={kind === 'sound' && !soundAvailable}
              title={kind === 'sound' && !soundAvailable ? t('video.soundTooShort') : undefined}
              onClick={() => begin?.(retakeAnim, clampTime(currentTime))}
              className="text-left hover:brightness-110 active:scale-[0.97] overflow-hidden cursor-pointer"
              style={{
                width: cardWidth,
                transition: 'filter 0.15s, transform 0.1s',
                background: 'transparent',
                border: 'none',
              }}
            >
              <div className="flex">
                <div
                  className="flex-shrink-0 relative overflow-hidden flex items-center justify-center"
                  style={{ width: thumbSize, height: thumbSize, background: 'rgba(255,255,255,0.045)' }}
                >
                  {kind === 'sound' ? <AudioWaveform size={18} aria-hidden="true" className="text-white/32" /> : <svg
                    width="18" height="18" viewBox="0 0 24 24" fill="none"
                    stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round"
                    className="text-white/32"
                  >
                    <path d="M4 7h3l1.5-2h7L17 7h3v12H4z" />
                    <circle cx="12" cy="13" r="3.5" />
                  </svg>}
                </div>
                <div className={`min-w-0 flex-1 flex flex-col justify-center ${isDesktop ? 'px-2 py-1.5' : 'px-2.5 py-2'}`}>
                  <div className={`text-white font-semibold leading-tight tracking-tight truncate ${isDesktop ? 'text-[12px]' : 'text-[13px]'}`}>
                    {title}
                  </div>
                  <div className={`text-white/50 leading-snug mt-0.5 truncate ${isDesktop ? 'text-[11px]' : 'text-[11px]'}`}>
                    {active && kind === 'retake' ? t('video.retakeClose') : t('video.retakeCurrent', formatTime(currentTime))}
                  </div>
                </div>
              </div>
            </button>
            <button
              data-testid={kind === 'retake' ? 'video-retake-pill-edit' : 'video-sound-pill-edit'}
              data-makaron-editor-tap-target="true"
              aria-label={t('video.retakeEdit')}
              aria-expanded={active}
              disabled={kind === 'sound' && !soundAvailable}
              title={kind === 'sound' && !soundAvailable ? t('video.soundTooShort') : undefined}
              onClick={() => begin?.(retakeAnim, clampTime(currentTime))}
              className={`mkr-liquid-pill mkr-retake-side-action ${active ? 'mkr-liquid-side-action' : ''} flex flex-col items-center justify-center overflow-hidden cursor-pointer active:scale-95 hover:brightness-110`}
              style={{
                width: detailWidth,
                background: active ? 'linear-gradient(135deg, rgba(217,70,239,0.18) 0%, rgba(192,38,211,0.30) 100%)' : 'rgba(255,255,255,0.035)',
                borderLeft: active ? '1px solid rgba(217,70,239,0.42)' : '1px solid rgba(255,255,255,0.10)',
                transition: 'background 180ms ease, border-color 180ms ease, color 180ms ease, transform 100ms ease',
              }}>
              <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" className={active ? 'text-fuchsia-200/80' : 'text-white/45'}>
                <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" /><path d="m15 5 4 4" />
              </svg>
              <span className={`font-medium ${isDesktop ? 'text-[9px]' : 'text-[10px]'} ${active ? 'text-fuchsia-100/70' : 'text-white/45'}`}>{t('video.retakeEdit')}</span>
            </button>
          </div>
        ))}
      </PillCarousel>
    </>
  );
}
