import { useState, type ReactNode } from 'react';
import { ArrowRight, RefreshCcw } from 'lucide-react';
import { useLocale } from '@/lib/i18n';
import { getThumbnailUrl } from '@/lib/supabase/storage';
import type { PresentedTip, TipCategory } from '@/lib/editor/tips-presentation';

export function tipPillSize(isDesktop: boolean) {
  return isDesktop
    ? { card: 'w-[176px] h-[64px]', height: 'h-[64px]', thumbnail: 'w-[64px]', actionWidth: 64 }
    : { card: 'w-[200px] h-[72px]', height: 'h-[72px]', thumbnail: 'w-[72px]', actionWidth: 72 };
}

const categoryBackground: Record<TipCategory, string> = {
  enhance: 'linear-gradient(145deg, rgba(217,70,239,0.075), rgba(12,12,16,0.44))',
  creative: 'linear-gradient(145deg, rgba(217,70,239,0.13), rgba(12,12,16,0.46))',
  wild: 'linear-gradient(145deg, rgba(239,68,68,0.12), rgba(12,12,16,0.46))',
  captions: 'linear-gradient(145deg, rgba(245,158,11,0.12), rgba(12,12,16,0.46))',
};

export function TipLoadingDots({ className = 'bg-white/30' }: { className?: string }) {
  return (
    <span className="flex items-center gap-0.5" aria-hidden="true">
      {[0, 1, 2].map(index => <span key={index} className={`typing-dot size-1 rounded-full ${className}`} />)}
    </span>
  );
}

function PillThumbnail({ className, children }: { className: string; children?: ReactNode }) {
  return <span className={`relative block h-full shrink-0 overflow-hidden bg-white/5 ${className}`}>{children}</span>;
}

export function EmptyTipPill({ isDesktop, loading }: { isDesktop: boolean; loading: boolean }) {
  const size = tipPillSize(isDesktop);
  return (
    <div
      aria-hidden="true"
      data-testid={loading ? undefined : 'tips-empty-card'}
      className={`mkr-liquid-placeholder mkr-liquid-placeholder-passive flex shrink-0 overflow-hidden rounded-2xl border border-fuchsia-500/10 ${size.card}`}
    >
      <PillThumbnail className={size.thumbnail} />
      <div className={`flex-1 space-y-1.5 p-2.5 ${loading ? '' : 'opacity-40'}`}>
        <div className="mkr-liquid-placeholder-line h-3 w-16 rounded" />
        <div className="mkr-liquid-placeholder-line h-2.5 w-24 rounded" />
      </div>
    </div>
  );
}

export function ReloadTipsPill({ isDesktop, onClick }: { isDesktop: boolean; onClick: () => void }) {
  const { t } = useLocale();
  const size = tipPillSize(isDesktop);
  return (
    <button type="button" onClick={onClick}
      className={`mkr-liquid-pill mkr-liquid-pill-strong flex shrink-0 cursor-pointer items-center overflow-hidden rounded-2xl border border-fuchsia-400/25 text-left text-white/85 transition-[filter] hover:brightness-125 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-fuchsia-300 ${size.card}`}>
      <PillThumbnail className={size.thumbnail}>
        <span className="grid size-full place-items-center text-fuchsia-200/80">
          <RefreshCcw size={19} aria-hidden="true" />
        </span>
      </PillThumbnail>
      <span className="min-w-0 flex-1 px-2 text-[11px] font-semibold leading-snug">{t('tips.reload')}</span>
    </button>
  );
}

function PreviewImage({ source, emoji }: { source: string; emoji: string }) {
  const [status, setStatus] = useState<'pending' | 'loaded' | 'failed'>('pending');
  if (status === 'failed') return <TipEmoji emoji={emoji} />;
  const remote = source.startsWith('http');
  return (
    <>
      {remote && status === 'pending' && <span className="mkr-liquid-placeholder absolute inset-0" />}
      <img src={remote ? getThumbnailUrl(source, 144, 60, 144) : source} alt="" draggable={false} loading="lazy"
        className={`size-full object-cover ${remote && status === 'pending' ? 'opacity-0' : ''}`}
        onLoad={() => setStatus('loaded')} onError={() => setStatus('failed')} />
    </>
  );
}

function TipEmoji({ emoji }: { emoji: string }) {
  return <span aria-hidden="true" className="grid size-full place-items-center text-2xl opacity-50">{emoji}</span>;
}

function TipThumbnail({ card }: { card: PresentedTip }) {
  const { preview, tip } = card;
  switch (preview.kind) {
    case 'image':
      return <PreviewImage key={preview.source} source={preview.source} emoji={tip.emoji} />;
    case 'preparing':
      return <span className="grid size-full place-items-center"><TipLoadingDots /></span>;
    case 'generating':
      return <span className="grid size-full place-items-center"><span className="size-5 rounded-full border-2 border-fuchsia-400/30 border-t-fuchsia-400 motion-safe:animate-spin" /></span>;
    default:
      return <TipEmoji emoji={tip.emoji} />;
  }
}

export function TipPill({ card, isDesktop, isEditing, selected, onChoose, onCommit }: {
  card: PresentedTip;
  isDesktop: boolean;
  isEditing: boolean;
  selected: boolean;
  onChoose: () => void;
  onCommit?: () => void;
}) {
  const { t } = useLocale();
  const { tip, index, preview } = card;
  const size = tipPillSize(isDesktop);
  const disabled = isEditing || preview.kind === 'preparing' || preview.kind === 'queued' || preview.kind === 'generating';
  return (
    <div className="flex shrink-0 items-stretch animate-tip-in">
      <button
        type="button"
        data-testid={`tip-card-${index}`}
        data-tip-category={tip.category}
        data-tip-label={tip.label}
        data-tip-status={tip.previewStatus || 'pending'}
        aria-pressed={preview.kind === 'image' ? selected : undefined}
        onClick={onChoose}
        disabled={disabled}
        className={`mkr-liquid-pill mkr-liquid-pill-strong ${size.card} overflow-hidden border text-left enabled:cursor-pointer enabled:hover:brightness-110 enabled:active:scale-[0.97] disabled:opacity-50 ${selected ? 'mkr-liquid-pill-selected border-fuchsia-500 ring-1 ring-fuchsia-500/50' : 'border-white/10'}`}
        style={{
          borderRadius: onCommit ? '16px 0 0 16px' : '16px',
          transition: 'border-radius 0.2s ease-out, filter 0.15s, transform 0.1s, border-color 0.15s',
          background: categoryBackground[tip.category],
        }}
      >
        <span className="flex h-full">
          <PillThumbnail className={size.thumbnail}><TipThumbnail card={card} /></PillThumbnail>
          <span className={`flex min-w-0 flex-1 flex-col justify-center ${isDesktop ? 'px-2 py-1.5' : 'px-2.5 py-2'}`}>
            <span className={`truncate font-semibold leading-tight text-white ${isDesktop ? 'text-[12px]' : 'text-[13px]'}`}>{tip.label}</span>
            <span className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-white/50">{tip.desc}</span>
          </span>
        </span>
      </button>
      <div className="shrink-0 overflow-hidden transition-[width] duration-200 ease-out motion-reduce:transition-none"
        style={{ width: onCommit ? size.actionWidth : 0 }}>
        {onCommit && (
          <button type="button" onClick={onCommit} disabled={isEditing || !tip.previewImage} aria-busy={!tip.previewImage || undefined}
            className={`mkr-liquid-pill mkr-liquid-side-action ${size.thumbnail} flex h-full cursor-pointer flex-col items-center justify-center gap-1.5 overflow-hidden rounded-r-2xl border border-l-0 border-fuchsia-500 text-fuchsia-200 active:scale-95 disabled:opacity-50`}
            style={{ background: 'linear-gradient(135deg, rgba(217,70,239,0.18), rgba(192,38,211,0.32))' }}>
            <ArrowRight size={18} aria-hidden="true" />
            <span className="whitespace-nowrap text-[10px] font-semibold leading-tight">{t('tips.continueEditing')}</span>
          </button>
        )}
      </div>
    </div>
  );
}
