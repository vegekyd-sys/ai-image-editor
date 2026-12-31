'use client';

import { isRedberry } from '@/lib/redberry-contract';

import { useState, useCallback, useRef, useEffect } from 'react';
import { Snapshot, ProjectAnimation, type VideoResolution } from '@/types';
import type { AnimationState } from '@/components/Editor';
import { useLocale } from '@/lib/i18n';
import MediaRefText from '@/components/MediaRefText';
import { resolveRetakeDetailPrompt } from '@/lib/video-retake-references';
import { getThumbnailUrl } from '@/lib/supabase/storage';
import { getModelInfo, getVideoModels } from '@/lib/model-registry';
import { getDefaultVideoModelId, getVideoModelCapability, normalizeVideoResolution, type VideoGenerationOperation, type VideoAspectRatioInput } from '@/lib/video-model-capabilities';

interface AnimateSheetProps {
  snapshots: Snapshot[];
  projectId: string;
  onClose: () => void;
  onOpenCUI?: () => void;
  onGeneratePrompt?: (imageUrls: string[]) => void;
  onPreviewImage?: (snapshotId: string) => void;
  animationState: AnimationState;
  onStateChange: (update: Partial<AnimationState>) => void;
  isDesktop?: boolean;
  desktopWidth?: number;
  mode?: 'create' | 'detail';
  detailAnimation?: ProjectAnimation;
  onRetry?: (animation: ProjectAnimation) => void;
}

export default function AnimateSheet({
  snapshots, projectId, onClose, onOpenCUI, onGeneratePrompt, onPreviewImage,
  animationState, onStateChange, isDesktop, desktopWidth = 500,
  mode = 'create', detailAnimation: initialDetailAnimation, onRetry,
}: AnimateSheetProps) {
  const { t } = useLocale();
  const liveMeta = snapshots.find(snapshot => snapshot.id === initialDetailAnimation?.id)?.videoMeta;
  const detailAnimation = initialDetailAnimation && liveMeta
    ? { ...initialDetailAnimation, status: liveMeta.status, duration: liveMeta.duration,
        retake: liveMeta.retake, videoModel: liveMeta.model, videoResolution: liveMeta.resolution,
        prompt: liveMeta.prompt, snapshotUrls: liveMeta.sourceUrls ?? initialDetailAnimation.snapshotUrls,
        error: liveMeta.error, videoUrl: liveMeta.videoUrl }
    : initialDetailAnimation;
  const isDetail = mode === 'detail' && !!detailAnimation;
  const { prompt, userHint, status, error, duration, videoModel = getDefaultVideoModelId(), videoResolution = 'auto' } = animationState;
  const videoModels = getVideoModels();
  const videoCapability = getVideoModelCapability(videoModel);
  const isHappyWan = videoModel === 'happywan';
  const kling45 = videoModel === 'kling-4.5';
  const isMuse = videoModel === 'muse-video-2';
  const isSeed26 = (videoModel === 'seedance-2.6' || videoModel === 'seedance-2.6-flash');
  const redberry = isRedberry(videoModel);
  const isMagi25 = videoModel === 'magi-2.5';
  const [magiVideoIds, setMagiVideoIds] = useState<string[]>([]);
  const audioInput = useRef<HTMLInputElement>(null);
  const [magiAudio, setMagiAudio] = useState<string[]>([]);
  const [audioBusy, setAudioBusy] = useState(false);
  const [audioError, setAudioError] = useState<'invalid' | 'failed' | null>(null);
  const supportsSource = isMagi25 || redberry || isHappyWan || isMuse || isSeed26;
  const usesReservation = kling45 || supportsSource;
  const [firstFrame, setFirstFrame] = useState(false);
  const [draftId, setDraftId] = useState('');
  const [useReferences, setUseReferences] = useState(Boolean(animationState.referenceMode));
  const drafts = kling45 ? snapshots.filter(s => s.videoMeta?.taskId?.startsWith('k45-') &&
    s.videoMeta.resolution === '480p' && s.videoMeta.status === 'completed' && s.videoMeta.duration) : [];
  const draft = drafts.find(s => s.id === draftId)?.videoMeta;
  const expired = Boolean(draft?.draftExpiresAt && draft.draftExpiresAt <= Date.now());
  const [operation, setHappyWanOperation] = useState<VideoGenerationOperation>('generate');
  const happyWanOperation = redberry || isMagi25 ? 'generate' : operation;
  const [happyWanSourceId, setHappyWanSourceId] = useState('');
  const [happyWanAudio, setHappyWanAudio] = useState(true);
  const [happyWanAspect, setHappyWanAspect] = useState<VideoAspectRatioInput>('auto');
  const videoRequest = useRef<{ body: string; id: string } | null>(null);
  const submittingVideo = useRef(false);
  const happyWanSources = supportsSource ? snapshots.filter(s => s.type === 'video' && s.videoMeta?.videoUrl && s.videoMeta.duration) : [];
  const magiVideos = isMagi25 ? happyWanSources.filter(s => magiVideoIds.includes(s.id)) : [];
  const magiSeconds = magiVideos.reduce((sum, s) => sum + s.videoMeta!.duration!, 0);
  const happyWanSource = isMagi25 ? undefined : happyWanSources.find(s => s.id === happyWanSourceId);
  const happyWanEdit = (isHappyWan || isSeed26) && happyWanOperation === 'edit';
  const happyWanExtend = isHappyWan && happyWanOperation === 'extend';
  const quoteDuration = kling45 ? draft?.duration ?? duration ?? 5 : supportsSource ? (happyWanEdit ? happyWanSource?.videoMeta?.duration : duration ?? 5) : duration;

  const resolutionOptions = videoCapability.supportedResolutions ?? [];
  const durationOptions = kling45 ? Array.from({ length: 43 }, (_, i) => i + 3) : isHappyWan ? Array.from({ length: 44 }, (_, i) => i + 2) : videoCapability.supportedDurations
    ?? [3, 4, 5, 7, 10, 15, 20, 30]
      .filter(seconds => seconds >= videoCapability.minOutputDuration && seconds <= videoCapability.maxOutputDuration);
  const resolvedResolution = videoResolution === 'auto'
    ? videoCapability.defaultResolution
    : normalizeVideoResolution(videoModel, videoResolution);
  const getVideoModelLabel = (id?: string | null) => {
    if (!id || id === 'upload') return '';
    const modelInfo = getModelInfo(id);
    return modelInfo ? t(modelInfo.nameKey as Parameters<typeof t>[0]) : id;
  };

  const [excludedIndices, setExcludedIndices] = useState<Set<number>>(new Set());
  const [selectedThumbId, setSelectedThumbId] = useState<string | null>(null);
  const [inlineImagePreview, setInlineImagePreview] = useState<{
    src: string;
    snapIdx: number;
    style: React.CSSProperties;
  } | null>(null);
  const [inlineImagePreviewLoadedUrl, setInlineImagePreviewLoadedUrl] = useState<string | null>(null);
  const inlineImagePreviewRef = useRef<HTMLSpanElement>(null);

  const allSnapshots = snapshots.filter(s => (!(kling45 || isMagi25 || isMuse || isSeed26 || redberry) || s.type !== 'video') && s.imageUrl?.startsWith('http'));
  const activeSnapshots = allSnapshots.filter((_, i) => !excludedIndices.has(i));
  const activeUrls = happyWanExtend || draft ? [] : activeSnapshots.filter(s => !usesReservation || s.type !== 'video').map(s => s.imageUrl!);
  const imageCount = activeUrls.length;
  const klingReference = kling45 && !draft && useReferences;
  const imageWorkflow = klingReference ? 'reference-to-video' : undefined;
  const canLockFrames = happyWanOperation === 'generate' && (
    (isMuse && imageCount === 1) || ((isSeed26 || (isMagi25 && !magiVideos.length && !magiAudio.length) || (redberry && !happyWanSource)) && (imageCount === 1 || imageCount === 2)));
  const lockFrames = canLockFrames && firstFrame;
  const isMagi2 = videoModel === 'magi-2';
  const tooManyImages = (isMagi2 || usesReservation) && imageCount > (kling45 && !klingReference ? 2 : videoCapability.maxImageReferences ?? 10);
  const invalidMagiRefs = isMagi25 && (magiVideos.length > 10 || magiSeconds > 30 || magiVideos.some(s => s.videoMeta!.duration! < 2));
  const validImageCount = !invalidMagiRefs && !(isMagi25 && (audioBusy || audioError)) && (!klingReference || imageCount > 0) && !tooManyImages && (isMagi2 || usesReservation || imageCount > 0);
  const [quote, setQuote] = useState<{ key: string; credits: number } | null>(null);
  const quoteKey = JSON.stringify({ model: videoModel, resolution: draft ? '1080p' : videoResolution, durationSec: quoteDuration, imageCount, imageWorkflow, ...(magiVideos.length ? { videoUrls: magiVideos.map(s => s.videoMeta!.videoUrl) } : {}), draftTaskId: draft?.taskId, ...(supportsSource ? { operation: happyWanOperation, referenceVideoDurationSec: isMagi25 ? magiSeconds : happyWanSource?.videoMeta?.duration ?? undefined } : {}), ...(videoModel === 'fal-h3-max' ? { imageUrls: activeUrls } : {}) });
  useEffect(() => {
    if (isDetail || quoteDuration == null) return;
    const controller = new AbortController();
    fetch('/api/billing/video-quote', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: quoteKey, signal: controller.signal })
      .then(async response => { if (!response.ok) throw new Error(); return response.json(); })
      .then(result => setQuote({ key: quoteKey, credits: result.credits }))
      .catch(() => { if (!controller.signal.aborted) setQuote(null); });
    return () => controller.abort();
  }, [isDetail, quoteDuration, quoteKey]);

  // ── Drag-to-dismiss (mobile only) ──
  const sheetRef = useRef<HTMLDivElement>(null);
  const dragStartY = useRef<number | null>(null);
  const [dragY, setDragY] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [entryAnimDone, setEntryAnimDone] = useState(false);

  // Mark entry animation as done after it plays
  useEffect(() => {
    if (isDesktop) { setEntryAnimDone(true); return; }
    const timer = setTimeout(() => setEntryAnimDone(true), 350);
    return () => clearTimeout(timer);
  }, [isDesktop]);

  const handleTouchStart = useCallback((e: React.TouchEvent) => {
    if (isDesktop) return;
    dragStartY.current = e.touches[0].clientY;
    setIsDragging(true);
  }, [isDesktop]);

  const handleTouchMove = useCallback((e: React.TouchEvent) => {
    if (dragStartY.current === null) return;
    const dy = e.touches[0].clientY - dragStartY.current;
    // Only allow dragging down
    setDragY(Math.max(0, dy));
  }, []);

  const handleTouchEnd = useCallback(() => {
    if (dragStartY.current === null) return;
    if (dragY > 120 && status !== 'submitting') {
      onClose();
    } else {
      setDragY(0);
    }
    dragStartY.current = null;
    setIsDragging(false);
  }, [dragY, onClose, status]);

  // Auto-resize textarea
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = textareaRef.current;
    if (el) {
      el.style.height = 'auto';
      el.style.height = Math.max(80, el.scrollHeight) + 'px';
    }
  }, [prompt]);

  const handleGenerateScript = useCallback(() => {
    if (!validImageCount || activeUrls.length < 1) return;
    const urls = usesReservation || isMagi2 || activeUrls.length <= 7
      ? activeUrls
      : [0, 1, 2, Math.floor(activeUrls.length / 2), activeUrls.length - 3, activeUrls.length - 2, activeUrls.length - 1]
        .map(i => activeUrls[Math.min(i, activeUrls.length - 1)]);
    onStateChange({ imageUrls: urls, error: null, prompt: '' });
    onGeneratePrompt?.(urls);
  }, [activeUrls, usesReservation, isMagi2, validImageCount, onStateChange, onGeneratePrompt]);

  const handleGenerate = useCallback(async () => {
    if (expired || (draftId && kling45 && !draft) || (!draft && !prompt.trim()) || !validImageCount || (usesReservation && (submittingVideo.current || quote?.key !== quoteKey))) return;
    const urls = usesReservation || isMagi2 || activeUrls.length <= 7
      ? activeUrls
      : [0, 1, 2, Math.floor(activeUrls.length / 2), activeUrls.length - 3, activeUrls.length - 2, activeUrls.length - 1]
        .map(i => activeUrls[Math.min(i, activeUrls.length - 1)]);
    onStateChange({ imageUrls: urls, status: 'submitting', error: null });
    try {
      const body = {
        projectId, imageUrls: urls, prompt: draft ? t('animate.k45.promote') : prompt.trim(),
        duration: usesReservation ? quoteDuration : duration, videoModel, videoResolution: draft ? '1080p' : videoResolution,
        ...(isMagi25 ? { videoUrls: magiVideos.map(s => s.videoMeta!.videoUrl), audioUrls: magiAudio, sourceSnapshotIds: magiVideos.map(s => s.id) } : {}),
        ...(kling45 ? { imageWorkflow, draftTaskId: draft?.taskId,
          aspectRatio: (imageCount && !klingReference) || draft ? undefined : happyWanAspect } : {}),
        ...(supportsSource ? { videoOperation: happyWanOperation, videoUrl: happyWanSource?.videoMeta?.videoUrl,
          aspectRatio: happyWanOperation === 'generate' && !(lockFrames && isSeed26) ? happyWanAspect : 'auto', generateAudio: isMuse || happyWanAudio,
          ...(lockFrames ? { imageWorkflow: 'image-to-video' } : {}) } : {}),
      };
      if (usesReservation) {
        submittingVideo.current = true;
        const fingerprint = JSON.stringify(body);
        if (videoRequest.current?.body !== fingerprint) videoRequest.current = { body: fingerprint, id: crypto.randomUUID() };
      }
      const res = await fetch('/api/video-snapshot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, ...(usesReservation ? { billingRequestId: videoRequest.current?.id, maxCredits: quote?.credits } : {}) }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to create task');
      videoRequest.current = null;
      onStateChange({ submittedMeta: json.videoMeta, taskId: json.taskId, snapshotId: json.snapshotId, status: 'polling', pollSeconds: 0 });
    } catch (err) {
      const raw = String(err);
      const friendly = klingReference && raw.includes('Invalid Kling @ImageN') ? t('animate.k45.references')
        : raw.includes('Draft unavailable') ? t('animate.k45.expired') : raw.includes('523') || raw.includes('unreachable') ? t('animate.errUnavailable')
        : raw.includes('500') || raw.includes('502') || raw.includes('503') ? t('animate.errFailed')
        : raw.replace(/Error:\s*/g, '').replace(/<[^>]+>/g, '').slice(0, 100);
      onStateChange({ error: friendly, status: 'error' });
    } finally {
      submittingVideo.current = false;
    }
  }, [prompt, projectId, activeUrls, duration, videoModel, videoResolution, isMagi2, isMagi25, magiVideos, magiAudio, supportsSource, isMuse, isSeed26, lockFrames, quote, quoteKey,
    happyWanOperation, happyWanSource, happyWanAspect, happyWanAudio, draft, draftId, expired, imageCount, klingReference, imageWorkflow, kling45, usesReservation, quoteDuration, validImageCount, onStateChange, t]);

  const canGenerate = (!kling45 || !draftId || Boolean(draft)) && !expired && (draft ? status !== 'submitting' && status !== 'polling' : prompt.trim().length > 0 && status === 'ready') && validImageCount && (!kling45 || quote?.key === quoteKey)
    && (!supportsSource || (quote?.key === quoteKey && (happyWanOperation === 'generate' || Boolean(happyWanSource))));
  const canGenerateScript = validImageCount && imageCount > 0 && (status === 'idle' || status === 'error' || status === 'ready');

  // Detail filmstrip: use ALL snapshots (unfiltered) so @N matches Agent's Media Index
  const detailUrls = snapshots.length > 0
    ? snapshots.map(s => s.imageUrl || s.image || '')
    : (detailAnimation?.snapshotUrls ?? []);
  const detailPrompt = detailAnimation?.retake
    ? resolveRetakeDetailPrompt(detailAnimation, snapshots, t('chat.referenceImage'))
    : detailAnimation?.prompt ?? '';
  const detailDuration = detailAnimation?.duration;
  const editRange = detailAnimation?.retake;
  const seconds = (value: number) => Number(value.toFixed(2));
  const detailResolution = detailAnimation?.videoModel && detailAnimation.videoModel !== 'upload'
    ? normalizeVideoResolution(detailAnimation.videoModel, detailAnimation.videoResolution ?? 'auto')
    : null;
  const detailAspectRatio = detailAnimation?.videoAspectRatio && detailAnimation.videoAspectRatio !== 'auto'
    ? detailAnimation.videoAspectRatio
    : null;

  const openInlineImagePreview = useCallback((index: number, triggerEl?: HTMLElement | null) => {
    const src = detailUrls[index];
    if (!src || !sheetRef.current) return;
    const sheetRect = sheetRef.current.getBoundingClientRect();
    const triggerRect = triggerEl?.getBoundingClientRect();
    const pw = Math.min(300, window.innerWidth * 0.6, Math.max(160, sheetRect.width - 16));
    let viewportLeft = sheetRect.left + (sheetRect.width - pw) / 2;
    let viewportTop = sheetRect.top + Math.max(8, Math.min(96, sheetRect.height - pw - 8));
    if (triggerRect) {
      viewportLeft = triggerRect.left + triggerRect.width / 2 - pw / 2;
      viewportLeft = Math.max(sheetRect.left + 8, Math.min(viewportLeft, sheetRect.right - pw - 8));

      const spaceAbove = triggerRect.top - sheetRect.top - 8;
      const spaceBelow = sheetRect.bottom - triggerRect.bottom - 8;
      viewportTop = spaceAbove >= pw || spaceAbove >= spaceBelow
        ? triggerRect.top - pw - 4
        : triggerRect.bottom + 4;
      viewportTop = Math.max(sheetRect.top + 8, Math.min(viewportTop, sheetRect.bottom - pw - 8));
    }
    setInlineImagePreview({
      src,
      snapIdx: index + 1,
      style: {
        position: 'absolute',
        left: viewportLeft - sheetRect.left,
        top: viewportTop - sheetRect.top,
        width: pw,
        height: pw,
        zIndex: 9999,
      },
    });
  }, [detailUrls]);

  useEffect(() => {
    if (!inlineImagePreview) return;
    const close = () => setInlineImagePreview(null);
    const isOutside = (target: EventTarget | null) => {
      if (!target) return false;
      const node = target as Node;
      if (inlineImagePreviewRef.current?.contains(node)) return false;
      return true;
    };
    const onPointerDown = (event: PointerEvent) => {
      if (isOutside(event.target)) close();
    };
    const onTouchStart = (event: TouchEvent) => {
      if (isOutside(event.target)) close();
    };
    document.addEventListener('scroll', close, true);
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('touchstart', onTouchStart, true);
    return () => {
      document.removeEventListener('scroll', close, true);
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('touchstart', onTouchStart, true);
    };
  }, [inlineImagePreview]);

  const getBottomButton = () => {
    if (status === 'submitting') {
      return { label: t('animate.submitting'), disabled: true, onClick: () => {} };
    }
    if (status === 'generating_prompt') {
      return { label: t('animate.aiWriting'), disabled: true, onClick: () => {} };
    }
    if (draft) return { label: t('animate.k45.promote'), disabled: !canGenerate, onClick: handleGenerate };
    if (!prompt.trim() && onGeneratePrompt) {
      return { label: t('animate.autoScript'), disabled: !canGenerateScript, onClick: handleGenerateScript };
    }
    return { label: t('animate.generateVideo'), disabled: !canGenerate, onClick: handleGenerate };
  };

  const bottomBtn = !isDetail ? getBottomButton() : null;
  const thumbSize = isDesktop ? 56 : 64;

  return (
    <>
      <style>{`
        @keyframes slideUpSheet { from { transform: translateY(100%); } to { transform: translateY(0); } }
        @keyframes slideLeftSheet { from { transform: translateX(100%); } to { transform: translateX(0); } }
        @keyframes shimmer { 0% { background-position: -200% 0; } 100% { background-position: 200% 0; } }
        .animate-sheet-thumb { transition: transform 0.15s, box-shadow 0.15s; }
        .animate-sheet-thumb:active { transform: scale(0.93); }
      `}</style>

      <div ref={sheetRef} data-testid="animate-sheet" style={{
        position: 'fixed',
        ...(isDesktop ? {
          top: 0, right: 0, bottom: 0, width: desktopWidth,
          borderRadius: 0,
          animation: 'slideLeftSheet 0.3s cubic-bezier(0.25, 0.46, 0.45, 0.94) both',
          zIndex: 300,
        } : {
          bottom: 0, left: 0, right: 0,
          maxHeight: '72dvh',
          borderRadius: '24px 24px 0 0',
          animation: !entryAnimDone ? 'slideUpSheet 0.3s cubic-bezier(0.25, 0.46, 0.45, 0.94) both' : 'none',
          zIndex: 202,
          transform: entryAnimDone ? `translateY(${dragY}px)` : undefined,
          transition: isDragging ? 'none' : 'transform 0.3s cubic-bezier(0.25, 0.46, 0.45, 0.94)',
        }),
        background: 'linear-gradient(180deg, #141416 0%, #0c0c0e 100%)',
        boxShadow: isDesktop ? '-12px 0 40px rgba(0,0,0,0.7)' : '0 -12px 40px rgba(0,0,0,0.7)',
        display: 'flex', flexDirection: 'column',
        border: isDesktop ? 'none' : undefined,
        borderTop: isDesktop ? undefined : '1px solid rgba(255,255,255,0.06)',
      }}>

        {/* Handle bar (mobile, drag-to-dismiss) / Header */}
        <div
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          style={{ padding: isDesktop ? '16px 20px 0' : '0 20px', position: 'relative', touchAction: isDesktop ? undefined : 'none' }}
        >
          {!isDesktop && (
            <div style={{
              width: 36, height: 4, borderRadius: 2,
              background: 'rgba(255,255,255,0.15)',
              margin: '10px auto 12px',
              cursor: 'grab',
            }} />
          )}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{
              fontSize: isDesktop ? '0.95rem' : '1rem',
              fontWeight: 700, color: '#fff',
              letterSpacing: '-0.01em',
            }}>
              {isDetail ? t('animate.detailTitle') : t('animate.title')}
            </div>
            <button
              disabled={status === 'submitting'}
              onClick={onClose}
              style={{
                background: 'rgba(255,255,255,0.06)', border: 'none', borderRadius: '50%',
                color: 'rgba(255,255,255,0.5)', fontSize: '1rem',
                width: 30, height: 30,
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                cursor: 'pointer', transition: 'background 0.15s',
              }}
              onMouseEnter={e => (e.currentTarget.style.background = 'rgba(255,255,255,0.12)')}
              onMouseLeave={e => (e.currentTarget.style.background = 'rgba(255,255,255,0.06)')}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>
            </button>
          </div>
        </div>

        {/* Scrollable content */}
        <div style={{ flex: 1, overflowY: 'auto', padding: '12px 20px 8px' }}>

          {/* ─── DETAIL MODE ─── */}
          {isDetail ? (
            <>
              {/* Script — read-only with clickable media refs */}
              <div style={{
                color: 'rgba(255,255,255,0.84)',
                fontSize: isDesktop ? '17px' : '17px', lineHeight: 1.6,
                whiteSpace: 'pre-wrap', wordBreak: 'break-word',
                marginBottom: 16,
              }}>
                {detailPrompt ? (
                  <MediaRefText text={detailPrompt} mediaUrls={detailUrls} onPreview={openInlineImagePreview} />
                ) : <span style={{ color: 'rgba(255,255,255,0.3)' }}>{t('animate.noScript')}</span>}
              </div>

              {/* Model + Duration + Status pills */}
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {detailAnimation?.videoModel && detailAnimation.videoModel !== 'upload' && (
                <div style={{
                  padding: '6px 12px', background: 'rgba(255,255,255,0.04)',
                  borderRadius: 8, border: '1px solid rgba(255,255,255,0.06)',
                  fontSize: '0.78rem', color: 'rgba(255,255,255,0.5)',
                }}>
                  {getVideoModelLabel(detailAnimation.videoModel)}
                </div>
                )}
                <div style={{
                  padding: '6px 12px', background: 'rgba(255,255,255,0.04)',
                  borderRadius: 8, border: '1px solid rgba(255,255,255,0.06)',
                  fontSize: '0.78rem', color: 'rgba(255,255,255,0.5)',
                }}>
                  {detailDuration != null
                    ? editRange ? t('animate.fullVideoDuration', seconds(detailDuration)) : t('animate.seconds', Math.round(detailDuration))
                    : t('animate.smart')}
                </div>
                {editRange && (
                  <div style={{ padding: '6px 12px', background: 'rgba(255,255,255,0.04)',
                    borderRadius: 8, border: '1px solid rgba(255,255,255,0.06)',
                    fontSize: '0.78rem', color: 'rgba(255,255,255,0.5)' }}>
                    {t('animate.localEditRange', seconds(editRange.start), seconds(editRange.end), seconds(editRange.end - editRange.start))}
                  </div>
                )}
                {editRange?.generationDuration != null && (
                  <div style={{ padding: '6px 12px', background: 'rgba(255,255,255,0.04)',
                    borderRadius: 8, border: '1px solid rgba(255,255,255,0.06)',
                    fontSize: '0.78rem', color: 'rgba(255,255,255,0.5)' }}>
                    {t('animate.generatedDuration', seconds(editRange.generationDuration))}
                  </div>
                )}
                {detailResolution && (
                <div style={{
                  padding: '6px 12px', background: 'rgba(255,255,255,0.04)',
                  borderRadius: 8, border: '1px solid rgba(255,255,255,0.06)',
                  fontSize: '0.78rem', color: 'rgba(255,255,255,0.5)',
                  fontWeight: 600,
                }}>
                  {detailResolution.toUpperCase()}
                </div>
                )}
                {detailAspectRatio && (
                <div style={{
                  padding: '6px 12px', background: 'rgba(255,255,255,0.04)',
                  borderRadius: 8, border: '1px solid rgba(255,255,255,0.06)',
                  fontSize: '0.78rem', color: 'rgba(255,255,255,0.5)',
                  fontWeight: 600,
                }}>
                  {detailAspectRatio}
                </div>
                )}
                <div style={{
                  padding: '6px 12px', borderRadius: 8,
                  border: '1px solid',
                  fontSize: '0.78rem', fontWeight: 500,
                  ...(detailAnimation?.status === 'completed'
                    ? { color: 'rgba(74,222,128,0.9)', borderColor: 'rgba(74,222,128,0.2)', background: 'rgba(74,222,128,0.06)' }
                    : detailAnimation?.status === 'processing'
                    ? { color: 'rgba(217,70,239,0.9)', borderColor: 'rgba(217,70,239,0.2)', background: 'rgba(217,70,239,0.06)' }
                    : { color: 'rgba(239,68,68,0.9)', borderColor: 'rgba(239,68,68,0.2)', background: 'rgba(239,68,68,0.06)' }),
                }}>
                  {detailAnimation?.status === 'completed' ? t('video.completed')
                    : detailAnimation?.status === 'processing' ? t('video.rendering')
                    : detailAnimation?.status === 'failed' ? t('video.failed')
                    : t('video.abandoned')}
                </div>
              </div>

              {editRange?.inputDuration != null && editRange.inputDuration > 0 && (
                <div style={{ marginTop: 8, fontSize: '0.75rem', color: 'rgba(255,255,255,0.4)' }}>
                  {t('animate.inputDuration', seconds(editRange.inputDuration))}
                </div>
              )}

              {/* Error reason for failed videos */}
              {detailAnimation?.status === 'failed' && detailAnimation.error && (
                <div style={{
                  marginTop: 12, padding: '10px 12px',
                  background: 'rgba(239,68,68,0.06)',
                  border: '1px solid rgba(239,68,68,0.15)',
                  borderRadius: 10,
                  fontSize: '0.78rem', color: 'rgba(239,68,68,0.85)',
                  lineHeight: 1.5,
                }}>
                  {detailAnimation.error}
                  {detailAnimation.error.includes('Invalid parameters') && (
                    <div style={{ marginTop: 6, color: 'rgba(255,255,255,0.5)', fontSize: '0.72rem' }}>
                      {t('video.invalidParamsHint')}
                    </div>
                  )}
                </div>
              )}
            </>
          ) : (
            /* ─── CREATE MODE ─── */
            <>
              {/* Filmstrip — clickable thumbnails with delete */}
              <div style={{
                display: happyWanExtend ? 'none' : 'flex', gap: 8, marginBottom: 16,
                flexWrap: 'wrap', paddingBottom: 4,
              }}>
                {allSnapshots.map((s, i) => {
                  const excluded = excludedIndices.has(i);
                  if (excluded) return null;
                  const activeIdx = allSnapshots.slice(0, i + 1).filter((_, j) => !excludedIndices.has(j)).length;
                  return (
                    <div key={s.id} style={{
                      flexShrink: 0, position: 'relative',
                    }}>
                      <button
                        className="animate-sheet-thumb"
                        onClick={() => { setSelectedThumbId(s.id); onPreviewImage?.(s.id); }}
                        style={{
                          width: thumbSize, height: thumbSize, borderRadius: 10,
                          overflow: 'hidden', background: 'rgba(255,255,255,0.04)',
                          border: selectedThumbId === s.id ? '2.5px solid rgba(217,70,239,0.9)' : '1.5px solid rgba(255,255,255,0.1)',
                          boxShadow: selectedThumbId === s.id ? '0 0 8px rgba(217,70,239,0.3)' : 'none',
                          cursor: 'pointer', padding: 0, display: 'block',
                          transition: 'border-color 0.15s, box-shadow 0.15s',
                        }}
                        onMouseEnter={e => { if (selectedThumbId !== s.id) e.currentTarget.style.borderColor = 'rgba(217,70,239,0.5)'; }}
                        onMouseLeave={e => { if (selectedThumbId !== s.id) e.currentTarget.style.borderColor = 'rgba(255,255,255,0.1)'; }}
                      >
                        { }
                        <img
                          src={s.imageUrl!}
                          alt={`snapshot ${activeIdx}`}
                          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block', pointerEvents: 'none' }}
                        />
                      </button>
                      {/* Delete button */}
                      <button
                        onClick={() => setExcludedIndices(prev => new Set([...prev, i]))}
                        style={{
                          position: 'absolute', top: -5, right: -5, zIndex: 2,
                          width: 18, height: 18, borderRadius: '50%',
                          background: 'rgba(0,0,0,0.8)', border: '1px solid rgba(255,255,255,0.15)',
                          color: 'rgba(255,255,255,0.7)', fontSize: '0.6rem',
                          display: 'flex', alignItems: 'center', justifyContent: 'center',
                          cursor: 'pointer', lineHeight: 1,
                        }}
                      >&times;</button>
                      {/* @index label */}
                      <div style={{
                        position: 'absolute', bottom: 2, right: 3,
                        fontSize: '0.55rem', color: 'rgba(255,255,255,0.8)',
                        background: 'rgba(0,0,0,0.6)', borderRadius: 3, padding: '0px 4px',
                        fontWeight: 600, letterSpacing: '0.02em', pointerEvents: 'none',
                        // i18n-ignore: provider token @ImageN
                      }}>{klingReference ? '@Image' : '@'}{activeIdx}</div>
                    </div>
                  );
                })}
                {activeSnapshots.length === 0 && (
                  <div style={{ color: 'rgba(255,255,255,0.25)', fontSize: '0.8rem', padding: '12px 0' }}>
                    {t('animate.allImagesRemoved')}
                  </div>
                )}
              </div>

              {/* Image count + action badges */}
              <div style={{
                display: 'flex', alignItems: 'center', gap: 6, marginBottom: 14,
                flexWrap: 'wrap',
              }}>
                {!happyWanExtend && (
                  <span style={{
                    fontSize: '0.7rem', color: 'rgba(255,255,255,0.35)',
                    background: 'rgba(255,255,255,0.04)',
                    padding: '3px 8px', borderRadius: 6,
                  }}>
                    {t('animate.imageCount', activeSnapshots.length)}
                  </span>
                )}
                {(kling45 || isMagi25) && !draft && excludedIndices.size > 0 && (
                  <button type="button" className="text-xs text-white/70 underline" onClick={() => setExcludedIndices(new Set())}>
                    {t('animate.k45.restore')}
                  </button>
                )}
                {onOpenCUI && !isDesktop && status !== 'idle' && (
                  <button
                    onClick={onOpenCUI}
                    style={{
                      background: 'none', border: '1px solid rgba(255,255,255,0.1)',
                      color: 'rgba(255,255,255,0.4)', borderRadius: 6, padding: '3px 8px',
                      fontSize: '0.7rem', cursor: 'pointer',
                    }}
                  >
                    {t('chat.viewInChat')}
                  </button>
                )}
                {/* AI rewrite button */}
                {status === 'generating_prompt' ? (
                  <span style={{
                    fontSize: '0.7rem', color: 'rgba(217,70,239,0.7)',
                    background: 'linear-gradient(90deg, rgba(217,70,239,0.08) 0%, rgba(168,85,247,0.12) 50%, rgba(217,70,239,0.08) 100%)',
                    backgroundSize: '200% 100%',
                    animation: 'shimmer 2s linear infinite',
                    padding: '3px 8px', borderRadius: 6,
                  }}>
                    {t('animate.aiWritingShort')}
                  </span>
                ) : onGeneratePrompt && !draft && status !== 'submitting' && prompt.trim() ? (
                  <button
                    onClick={handleGenerateScript}
                    disabled={!canGenerateScript}
                    style={{
                      background: 'none', border: '1px solid rgba(217,70,239,0.3)',
                      color: 'rgba(217,70,239,0.8)', borderRadius: 6, padding: '3px 8px',
                      fontSize: '0.7rem', cursor: canGenerateScript ? 'pointer' : 'default',
                      opacity: canGenerateScript ? 1 : 0.4,
                    }}
                  >
                    {status === 'error' ? t('animate.aiRetry') : t('animate.aiRewrite')}
                  </button>
                ) : null}
              </div>

              {/* User hint — optional requirements */}
              {onGeneratePrompt && <div style={{ marginBottom: 12 }}>
                <div style={{
                  fontSize: '0.7rem', color: 'rgba(255,255,255,0.35)',
                  fontWeight: 600, marginBottom: 5, letterSpacing: '0.03em',
                }}>
                  {t('animate.hintLabel')}
                </div>
                <input
                  type="text"
                  value={userHint}
                  onChange={e => onStateChange({ userHint: e.target.value })}
                  placeholder={t('animate.hintPlaceholder')}
                  disabled={Boolean(draft) || status === 'generating_prompt' || status === 'submitting'}
                  style={{
                    width: '100%',
                    background: 'rgba(255,255,255,0.04)',
                    border: '1px solid rgba(255,255,255,0.08)',
                    borderRadius: 10, padding: '9px 12px',
                    color: '#fff',
                    fontSize: isDesktop ? '0.82rem' : '0.9rem',
                    outline: 'none', boxSizing: 'border-box',
                    fontFamily: 'inherit',
                    transition: 'border-color 0.15s',
                  }}
                  onFocus={e => (e.currentTarget.style.borderColor = 'rgba(217,70,239,0.4)')}
                  onBlur={e => (e.currentTarget.style.borderColor = 'rgba(255,255,255,0.08)')}
                />
              </div>}

              {/* Script textarea — auto-resizes */}
              <div style={{ marginBottom: 12 }}>
                <div style={{
                  fontSize: '0.7rem', color: 'rgba(255,255,255,0.35)',
                  fontWeight: 600, marginBottom: 5, letterSpacing: '0.03em',
                }}>
                  {t('animate.storyLabel')}
                </div>
                <textarea
                  ref={textareaRef}
                  value={draft?.prompt ?? prompt}
                  onChange={e => {
                    onStateChange({ prompt: e.target.value });
                    if (status !== 'ready') onStateChange({ status: 'ready' });
                  }}
                  disabled={Boolean(draft) || status === 'generating_prompt'}
                  placeholder={status === 'generating_prompt' ? t('animate.aiAnalyzing') : t('animate.storyPlaceholder')}
                  style={{
                    width: '100%', minHeight: 80,
                    backgroundColor: status === 'generating_prompt' ? 'transparent' : 'rgba(255,255,255,0.04)',
                    backgroundImage: status === 'generating_prompt'
                      ? 'linear-gradient(90deg, rgba(217,70,239,0.04) 0%, rgba(168,85,247,0.08) 50%, rgba(217,70,239,0.04) 100%)'
                      : 'none',
                    backgroundSize: '200% 100%',
                    animation: status === 'generating_prompt' ? 'shimmer 2s linear infinite' : 'none',
                    border: '1px solid',
                    borderColor: status === 'generating_prompt' ? 'rgba(217,70,239,0.2)' : 'rgba(255,255,255,0.08)',
                    borderRadius: 14, padding: '12px 14px',
                    color: status === 'generating_prompt' ? 'rgba(255,255,255,0.4)' : '#fff',
                    fontSize: isDesktop ? '0.85rem' : '0.95rem', lineHeight: 1.65,
                    resize: 'none', outline: 'none',
                    boxSizing: 'border-box',
                    fontFamily: 'inherit',
                    transition: 'border-color 0.2s, background 0.2s',
                    overflow: 'hidden',
                  }}
                  onFocus={e => {
                    if (status !== 'generating_prompt') e.currentTarget.style.borderColor = 'rgba(217,70,239,0.4)';
                  }}
                  onBlur={e => {
                    if (status !== 'generating_prompt') e.currentTarget.style.borderColor = 'rgba(255,255,255,0.08)';
                  }}
                />
              </div>

              {/* Model selector */}
              {!animationState.referenceMode && status !== 'submitting' && (
                <div style={{ marginBottom: 10 }}>
                  <div style={{
                    fontSize: '0.7rem', color: 'rgba(255,255,255,0.35)',
                    fontWeight: 600, marginBottom: 5, letterSpacing: '0.03em',
                  }}>{t('animate.model')}</div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {videoModels.map(m => (
                      <button key={m.id} onClick={() => onStateChange({ videoModel: m.id, videoResolution: 'auto', ...((m.id === 'seedance-2.6' || m.id === 'seedance-2.6-flash') || m.id === 'magi-2.5' || m.id === 'muse-video-2' || isRedberry(m.id) || m.id === 'happywan' || m.id === 'kling-4.5' ? { duration: 5 } : {}) })}
                        style={{
                          flex: '1 1 120px', padding: '8px 12px', borderRadius: 10,
                          border: `1px solid ${videoModel === m.id ? 'rgba(232,121,249,0.5)' : 'rgba(255,255,255,0.08)'}`,
                          background: videoModel === m.id ? 'rgba(232,121,249,0.1)' : 'rgba(255,255,255,0.04)',
                          color: videoModel === m.id ? '#e879f9' : 'rgba(255,255,255,0.5)',
                          fontSize: '0.82rem', cursor: 'pointer', transition: 'all 0.15s',
                        }}>
                        {t(m.nameKey as Parameters<typeof t>[0])}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {status !== 'submitting' && tooManyImages && (
                <p role="status" style={{ color: '#f5a0a0', fontSize: '0.74rem', margin: '5px 0 0' }}>{t(isMagi25 ? 'animate.magi25.limit' : videoModel === 'seedance-2.6-flash' ? 'animate.seed26Flash.limit' : isSeed26 ? 'animate.seed26.limit' : isMuse ? 'animate.muse2.limit' : klingReference ? 'animate.k45.references' : kling45 ? 'animate.k45.limit' : redberry ? 'animate.redberry.limit' : isHappyWan ? 'animate.happywan.referenceLimit' : 'animate.magi2.referenceLimit')}</p>
              )}

              {/* Resolution selector */}
              {!draft && status !== 'submitting' && resolutionOptions.length > 0 && (
                <div style={{ marginBottom: 10 }}>
                  <div style={{
                    fontSize: '0.7rem', color: 'rgba(255,255,255,0.35)',
                    fontWeight: 600, marginBottom: 5, letterSpacing: '0.03em',
                  }}>{t('model.resolution')}</div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {(['auto', ...resolutionOptions] as VideoResolution[]).map(resolution => {
                      const active = resolution === 'auto'
                        ? videoResolution === 'auto'
                        : videoResolution !== 'auto' && resolvedResolution === resolution;
                      const label = resolution === 'auto'
                        ? `${t('model.resolution.auto')} ${videoCapability.defaultResolution ?? ''}`.trim()
                        : resolution === '4k-hdr' ? '4K HDR' : redberry && resolution === '4k' ? '4K SDR' : resolution.toUpperCase();
                      return (
                        <button key={resolution} onClick={() => onStateChange({ videoResolution: resolution })}
                          style={{
                            padding: '7px 10px', borderRadius: 9,
                            border: `1px solid ${active ? 'rgba(232,121,249,0.5)' : 'rgba(255,255,255,0.08)'}`,
                            background: active ? 'rgba(232,121,249,0.1)' : 'rgba(255,255,255,0.04)',
                            color: active ? '#e879f9' : 'rgba(255,255,255,0.5)',
                            fontSize: '0.78rem', fontWeight: 700, cursor: 'pointer',
                          }}>
                          {label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {kling45 && status !== 'submitting' && (
                <div className="mb-3 grid gap-2 text-xs text-white/70">
                  <p>{t('model.kling45.desc')}</p>
                  {drafts.length > 0 && <label>{t('animate.k45.promote')}
                    <select className="ml-2 bg-transparent" value={draftId} onChange={e => setDraftId(e.target.value)}>
                      <option value="">{t('animate.k45.new')}</option>
                      {drafts.map(s => <option key={s.id} value={s.id}>#{snapshots.indexOf(s)+1} · {t('animate.seconds', s.videoMeta!.duration!)}</option>)}
                    </select>
                  </label>}
                  {draft?.draftExpiresAt && <p role="status">{expired ? t('animate.k45.expired') :
                    t('animate.k45.until', new Date(draft.draftExpiresAt).toLocaleString())}</p>}
                  {!draft && <label>
                    <input type="checkbox" checked={useReferences} onChange={e => setUseReferences(e.target.checked)} /> {t('animate.k45.referenceMode')}
                  </label>}
                  {klingReference ? <p>{t('animate.k45.references')}</p> : imageCount > 0 && !draft && <p>{t('animate.k45.frames')}</p>}
                  {klingReference && imageCount > 1 && <p role="note" className="text-amber-200">{t('animate.k45.collage')}</p>}
                  {!draft && (!imageCount || klingReference) && <label>{t('animate.happywan.aspect')}
                    <select className="ml-2 bg-transparent" disabled={isSeed26 && lockFrames} value={isSeed26 && lockFrames ? 'auto' : happyWanAspect ?? 'auto'} onChange={e => setHappyWanAspect(e.target.value as VideoAspectRatioInput)}>
                      <option value="auto">{t('model.resolution.auto')}</option>
                      {videoCapability.supportedAspectRatios?.map(r => <option key={r}>{r}</option>)}
                    </select>
                  </label>}
                </div>
              )}
              {supportsSource && status !== 'submitting' && (
                <div className="mb-3 flex flex-wrap items-end gap-3 text-sm text-white/80">
                  {!redberry && !isMagi25 && <label className="grid gap-1">
                    {t('animate.happywan.operation')}
                    <select className="rounded-lg border border-white/20 bg-neutral-900 px-2 py-1.5"
                      value={happyWanOperation} onChange={e => { setHappyWanOperation(e.target.value as VideoGenerationOperation); setHappyWanSourceId(''); }}>
                      <option value="generate">{t('animate.happywan.generate')}</option>
                      <option value="edit">{t('animate.happywan.edit')}</option>
                      <option value="extend">{t('animate.happywan.extend')}</option>
                    </select>
                  </label>}
                  {happyWanOperation === 'generate' && (
                    <label className="grid gap-1">
                      {t('animate.happywan.aspect')}
                      <select className="rounded-lg border border-white/20 bg-neutral-900 px-2 py-1.5"
                        disabled={isSeed26 && lockFrames} value={isSeed26 && lockFrames ? 'auto' : happyWanAspect ?? 'auto'} onChange={e => setHappyWanAspect(e.target.value as VideoAspectRatioInput)}>
                        <option value="auto">{t('model.resolution.auto')}</option>
                        {videoCapability.supportedAspectRatios?.map(ratio => <option key={ratio}>{ratio}</option>)}
                      </select>
                    </label>
                  )}
                  {(redberry || happyWanOperation !== 'generate') && (
                    <label className="grid gap-1">
                      {t(redberry ? 'animate.redberry.reference' : 'animate.happywan.source')}
                      <select className="rounded-lg border border-white/20 bg-neutral-900 px-2 py-1.5"
                        value={happyWanSourceId} onChange={e => setHappyWanSourceId(e.target.value)}>
                        <option value="">{t('animate.happywan.selectSource')}</option>
                        {happyWanSources.map(source => (
                          <option key={source.id} value={source.id}>
                            {t('animate.happywan.source')} {snapshots.indexOf(source) + 1} · {t('animate.seconds', seconds(source.videoMeta!.duration!))}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {isMagi25 && <>
                    {happyWanSources.length > 0 && <fieldset className="w-full">
                      <legend>{t('animate.magi25.videos')}</legend>
                      <div className="flex flex-wrap gap-x-3">
                        {happyWanSources.map(s => <label key={s.id} className="flex min-h-9 items-center gap-1">
                          <input type="checkbox" checked={magiVideoIds.includes(s.id)} onChange={e => {
                            const checked = e.target.checked;
                            setMagiVideoIds(ids => checked ? [...ids, s.id] : ids.filter(id => id !== s.id));
                          }} />
                          {t('animate.happywan.source')} {snapshots.indexOf(s) + 1} · {t('animate.seconds', seconds(s.videoMeta!.duration!))}
                        </label>)}
                      </div>
                    </fieldset>}
                    <label className="grid min-w-0 gap-1">
                      {t('animate.magi25.audio')}
                      <input ref={audioInput} type="file" accept=".mp3,.wav" multiple disabled={audioBusy} className="max-w-full text-xs"
                        onChange={async e => {
                          const files = Array.from(e.currentTarget.files ?? []);
                          if (!files.length) return;
                          setMagiAudio([]);
                          setAudioError(null);
                          if (files.length > 10 || files.some(file => file.size > 15_000_000 || !/\.(wav|mp3)$/i.test(file.name))) {
                            setAudioError('invalid');
                            return;
                          }
                          setAudioBusy(true);
                          try {
                            const urls = [];
                            for (const file of files) {
                              const contentType = /\.wav$/i.test(file.name) ? 'audio/wav' : 'audio/mpeg';
                              const res = await fetch('/api/storage/upload-url', { method: 'POST', headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ projectId, filename: file.name, uploadKind: 'audio', contentType }) });
                              if (!res.ok) throw new Error();
                              const { uploadUrl, publicUrl } = await res.json();
                              const upload = await fetch(uploadUrl, { method: 'PUT', headers: { 'Content-Type': contentType }, body: file });
                              if (!upload.ok) throw new Error();
                              urls.push(publicUrl);
                            }
                            setMagiAudio(urls);
                          } catch {
                            setAudioError('failed');
                          } finally { setAudioBusy(false); }
                        }} />
                    </label>
                    {(audioError || magiAudio.length > 0) && <button type="button" className="underline" onClick={() => {
                      setMagiAudio([]); setAudioError(null);
                      if (audioInput.current) audioInput.current.value = '';
                    }}>{t('animate.magi25.clear')}</button>}
                    {audioError && <p role="alert">{t(audioError === 'invalid' ? 'animate.magi25.invalid' : 'animate.magi25.failed')}</p>}
                    <p className="w-full text-xs" role="status" style={{ color: invalidMagiRefs ? '#f5a0a0' : undefined }}>{t('animate.magi25.limit')}</p>
                  </>}
                  {canLockFrames && (
                    <label className="flex min-h-9 items-center gap-2">
                      <input type="checkbox" checked={firstFrame} onChange={e => setFirstFrame(e.target.checked)} />
                      {t(isSeed26 || isMagi25 || redberry ? 'animate.seed26.frame' : 'animate.muse2.frame')}
                    </label>
                  )}
                  {(isMagi25 || redberry || isHappyWan || isSeed26) && <label className="flex min-h-9 items-center gap-2">
                    <input type="checkbox" checked={happyWanAudio} onChange={e => setHappyWanAudio(e.target.checked)} />
                    {t('animate.happywan.audio')}
                  </label>}
                </div>
              )}

              {/* Duration + cost row */}
              {status !== 'submitting' && (
                <div style={{ display: 'flex', gap: 10, marginBottom: 10 }}>
                  <div style={{ flex: 1 }}>
                    <div style={{
                      fontSize: '0.7rem', color: 'rgba(255,255,255,0.35)',
                      fontWeight: 600, marginBottom: 5, letterSpacing: '0.03em',
                    }}>{t('animate.duration')}</div>
                    {happyWanEdit || draft ? (
                      <div className="text-sm text-white/60">{quoteDuration ? t('animate.seconds', seconds(quoteDuration)) : t('animate.happywan.sourceDuration')}</div>
                    ) : <select
                      value={usesReservation ? duration ?? 5 : duration ?? 'smart'}
                      onChange={e => {
                        const v = e.target.value;
                        onStateChange({ duration: v === 'smart' ? null : Number(v) });
                      }}
                      style={{
                        width: '100%', background: 'rgba(255,255,255,0.04)',
                        border: '1px solid rgba(255,255,255,0.08)',
                        borderRadius: 10, padding: '9px 12px',
                        color: '#fff', fontSize: '0.82rem', cursor: 'pointer',
                        outline: 'none',
                      }}
                    >
                      {durationOptions.map(s => (
                        <option key={s} value={s}>{t('animate.seconds', s)}</option>
                      ))}
                      {!usesReservation && <option value="smart">{t('animate.smart')}</option>}
                    </select>}
                  </div>
                  <div style={{ flex: 1 }}>
                    <div style={{
                      fontSize: '0.7rem', color: 'rgba(255,255,255,0.35)',
                      fontWeight: 600, marginBottom: 5, letterSpacing: '0.03em',
                    }}>{t('animate.costEstimate')}</div>
                    <div style={{
                      padding: '9px 12px', background: 'rgba(255,255,255,0.03)',
                      borderRadius: 10, border: '1px solid rgba(255,255,255,0.06)',
                      fontSize: '0.82rem', color: 'rgba(255,255,255,0.4)',
                    }}>
                      {quoteDuration != null
                        ? quote?.key === quoteKey
                          ? t('mediaPricing.quoteCredits').replace('{credits}', String(quote.credits))
                          : t('mediaPricing.quoteUnavailable')
                        : t('animate.costByDuration')}
                    </div>
                  </div>
                </div>
              )}

              {/* Error */}
              {status === 'error' && error && (
                <div style={{
                  background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.2)',
                  borderRadius: 12, padding: '10px 14px', color: 'rgba(239,68,68,0.85)',
                  fontSize: '0.82rem', marginTop: 4,
                }}>
                  {error}
                </div>
              )}
            </>
          )}
        </div>

        {/* Retry button — detail mode, failed only */}
        {isDetail && detailAnimation?.status === 'failed' && onRetry && (
          <div style={{
            padding: '14px 20px',
            paddingBottom: 'max(14px, env(safe-area-inset-bottom))',
            borderTop: '1px solid rgba(255,255,255,0.04)',
          }}>
            <button
              onClick={() => onRetry(detailAnimation)}
              style={{
                width: '100%', padding: '14px',
                background: 'linear-gradient(135deg, #d946ef 0%, #a855f7 50%, #7c3aed 100%)',
                border: 'none', borderRadius: 14,
                color: '#fff',
                fontSize: '0.95rem', fontWeight: 700,
                cursor: 'pointer',
                letterSpacing: '-0.01em',
                transition: 'opacity 0.15s, transform 0.1s',
                boxShadow: '0 4px 20px rgba(217,70,239,0.3)',
              }}
              onMouseDown={e => (e.currentTarget.style.transform = 'scale(0.98)')}
              onMouseUp={e => (e.currentTarget.style.transform = 'scale(1)')}
              onMouseLeave={e => (e.currentTarget.style.transform = 'scale(1)')}
            >
              {t('video.retry')}
            </button>
          </div>
        )}

        {/* Sticky bottom button — create mode only */}
        {!isDetail && bottomBtn && (
          <div style={{
            padding: '14px 20px',
            paddingBottom: 'max(14px, env(safe-area-inset-bottom))',
            borderTop: '1px solid rgba(255,255,255,0.04)',
          }}>
            <button
              onClick={bottomBtn.onClick}
              disabled={bottomBtn.disabled}
              style={{
                width: '100%', padding: '14px',
                background: !bottomBtn.disabled
                  ? 'linear-gradient(135deg, #d946ef 0%, #a855f7 50%, #7c3aed 100%)'
                  : 'rgba(255,255,255,0.06)',
                border: 'none', borderRadius: 14,
                color: !bottomBtn.disabled ? '#fff' : 'rgba(255,255,255,0.25)',
                fontSize: '0.95rem', fontWeight: 700,
                cursor: !bottomBtn.disabled ? 'pointer' : 'not-allowed',
                letterSpacing: '-0.01em',
                transition: 'opacity 0.15s, transform 0.1s',
                boxShadow: !bottomBtn.disabled ? '0 4px 20px rgba(217,70,239,0.3)' : 'none',
              }}
              onMouseDown={e => { if (!bottomBtn.disabled) e.currentTarget.style.transform = 'scale(0.98)'; }}
              onMouseUp={e => (e.currentTarget.style.transform = 'scale(1)')}
              onMouseLeave={e => (e.currentTarget.style.transform = 'scale(1)')}
            >
              {bottomBtn.label}
            </button>
          </div>
        )}

        {inlineImagePreview && detailUrls[inlineImagePreview.snapIdx - 1] === inlineImagePreview.src && (() => {
          const previewUrl = inlineImagePreview.src.startsWith('http')
            ? getThumbnailUrl(inlineImagePreview.src, 400, 90, 400, 'cover')
            : inlineImagePreview.src;
          const imgLoaded = inlineImagePreviewLoadedUrl === previewUrl;
          return (
            <span
              ref={inlineImagePreviewRef}
              data-testid="animate-inline-image-preview"
              className="rounded-xl overflow-hidden shadow-2xl border border-white/10 bg-black"
              style={{
                ...inlineImagePreview.style,
                display: 'block',
                WebkitTouchCallout: 'none',
                WebkitUserSelect: 'none',
                userSelect: 'none',
              }}
              onClick={(e) => e.stopPropagation()}
              onContextMenu={(e) => e.preventDefault()}
            >
              {!imgLoaded && (
                <span style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', position: 'absolute', inset: 0, background: '#111' }}>
                  <span style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                    <span className="text-white/30 text-xs">@{inlineImagePreview.snapIdx}</span>
                    <span className="animate-spin" style={{ width: 14, height: 14, border: '2px solid rgba(255,255,255,0.15)', borderTopColor: 'rgba(255,255,255,0.5)', borderRadius: '50%' }} />
                  </span>
                </span>
              )}
              { }
              <img
                src={previewUrl}
                alt=""
                draggable={false}
                onLoad={() => setInlineImagePreviewLoadedUrl(previewUrl)}
                style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block', WebkitTouchCallout: 'none', WebkitUserSelect: 'none', userSelect: 'none' }}
              />
              {imgLoaded && (
                <span
                  className="bg-black/60 backdrop-blur text-white text-sm font-medium px-1.5 py-0.5 rounded-md"
                  style={{ position: 'absolute', bottom: 8, left: 8 }}
                >
                  @{inlineImagePreview.snapIdx}
                </span>
              )}
            </span>
          );
        })()}
      </div>
    </>
  );
}
