'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Plus, RefreshCcw } from 'lucide-react';
import { useLocale } from '@/lib/i18n';
import type { Tip } from '@/types';
import type { PresentedTip, PresentedTipCategory, TipCategory, TipsPresentation } from '@/lib/editor/tips-presentation';
import PillCarousel from './PillCarousel';
import { EmptyTipPill, TipLoadingDots, TipPill, tipPillSize } from './TipPill';

interface TipsBarProps {
  presentation: TipsPresentation;
  isEditing: boolean;
  isDesktop?: boolean;
  initialCategory?: TipCategory;
  previewingIndex: number | null;
  onTipClick: (tip: Tip, index: number) => void;
  editActions?: {
    dismiss: () => void;
    commit: () => void;
    retryPreview: (tip: Tip) => void;
    loadMore: (category: TipCategory) => void;
    preparePreviews: (category: TipCategory) => void;
    retryCategory: (category: TipCategory) => void;
    retryAll: () => void;
  };
}

function MoreTips({ category, isDesktop, disabled, onClick }: {
  category: PresentedTipCategory;
  isDesktop: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  const { t } = useLocale();
  const loading = category.more === 'loading';
  return (
    <button type="button" onClick={onClick} disabled={disabled || loading} aria-busy={loading} aria-label={t('tips.more')}
      className={`mkr-liquid-pill mkr-liquid-pill-strong flex shrink-0 cursor-pointer flex-col items-center justify-center gap-1 rounded-2xl border border-dashed border-white/15 px-2 transition-transform active:scale-95 disabled:opacity-40 ${tipPillSize(isDesktop).height} ${isDesktop ? 'min-w-[56px]' : 'min-w-[64px]'}`}
      style={{ background: category.activeBg.replace('0.18', '0.08') }}>
      {loading ? <span className="size-4 rounded-full border-2 border-white/20 border-t-white/60 motion-safe:animate-spin" /> : (
        <>
          <Plus size={14} aria-hidden="true" className="opacity-50" />
          <span className="whitespace-nowrap text-[9px] font-medium opacity-70" style={{ color: category.activeText }}>{t('tips.more')}</span>
        </>
      )}
    </button>
  );
}

function ReloadTips({ onClick }: { onClick: () => void }) {
  const { t } = useLocale();
  return (
    <button type="button" onClick={onClick}
      className="mkr-liquid-pill mkr-liquid-pill-strong mx-auto flex shrink-0 cursor-pointer items-center gap-2 rounded-full border border-white/10 bg-white/5 px-4 py-2.5 transition-transform active:scale-95">
      <RefreshCcw size={16} aria-hidden="true" className="text-white/50" />
      <span className="text-[13px] text-white/60">{t('tips.reload')}</span>
    </button>
  );
}

export default function TipsBar({
  presentation, isEditing, isDesktop = false, initialCategory, previewingIndex, onTipClick, editActions,
}: TipsBarProps) {
  const { categories, state, fetching, count, readOnly } = presentation;
  const scrollRef = useRef<HTMLDivElement>(null);
  const cardRefs = useRef(new Map<number, HTMLDivElement>());
  const [activeCategory, setActiveCategory] = useState<TipCategory>('enhance');
  const [emptyCardCount, setEmptyCardCount] = useState(1);
  const isVisitorEmpty = state === 'visitor-empty';

  useLayoutEffect(() => {
    if (!isVisitorEmpty) return;
    const row = scrollRef.current;
    const firstCard = row?.firstElementChild;
    if (!row || !firstCard) return;

    const fitCards = () => {
      const style = getComputedStyle(row);
      const padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
      const gap = parseFloat(style.columnGap) || 0;
      const availableWidth = row.getBoundingClientRect().width - padding;
      const cardWidth = firstCard.getBoundingClientRect().width;
      if (availableWidth > 0 && cardWidth > 0) {
        setEmptyCardCount(Math.ceil(availableWidth / (cardWidth + gap)));
      }
    };
    fitCards();

    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(fitCards);
    observer.observe(row);
    observer.observe(firstCard);
    return () => observer.disconnect();
  }, [isVisitorEmpty]);
  const actions = readOnly ? undefined : editActions;
  const currentCategory = categories.some(group => group.id === activeCategory && group.cards.length)
    ? activeCategory
    : categories.find(group => group.cards.length)?.id;

  const scrollToCard = useCallback((index: number, center = false) => {
    const row = scrollRef.current;
    const card = cardRefs.current.get(index);
    if (!row || !card || !row.scrollTo) return;
    const offset = card.getBoundingClientRect().left - row.getBoundingClientRect().left;
    const alignment = center ? (row.clientWidth - card.offsetWidth) / 2 : 12;
    row.scrollTo({
      left: Math.max(0, row.scrollLeft + offset - alignment),
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    });
  }, []);

  const firstInInitialCategory = initialCategory && initialCategory !== 'enhance'
    ? categories.find(group => group.id === initialCategory)?.cards[0]?.index
    : undefined;
  useEffect(() => {
    if (firstInInitialCategory === undefined) return;
    const timer = setTimeout(() => scrollToCard(firstInInitialCategory), 80);
    return () => clearTimeout(timer);
  }, [firstInInitialCategory, scrollToCard]);

  useEffect(() => {
    if (previewingIndex === null) return;
    const timer = setTimeout(() => scrollToCard(previewingIndex, true), 220);
    return () => clearTimeout(timer);
  }, [previewingIndex, scrollToCard]);

  function handleScroll() {
    const row = scrollRef.current;
    if (!row) return;
    const { left, right } = row.getBoundingClientRect();
    let dominant: TipCategory | undefined;
    let maxWidth = 0;
    for (const group of categories) {
      let width = 0;
      for (const { index } of group.cards) {
        const bounds = cardRefs.current.get(index)?.getBoundingClientRect();
        if (bounds) width += Math.max(0, Math.min(bounds.right, right) - Math.max(bounds.left, left));
      }
      if (width > maxWidth) {
        dominant = group.id;
        maxWidth = width;
      }
    }
    if (dominant) setActiveCategory(dominant);
  }

  function chooseCard(card: PresentedTip, selected: boolean) {
    if (selected && actions) actions.dismiss();
    else if (card.preview.kind === 'failed' && actions) actions.retryPreview(card.tip);
    else onTipClick(card.tip, card.index);
  }

  const toolbar = categories.map(group => {
    const layout = 'flex flex-1 items-center justify-center py-2 text-[11px] font-medium tracking-wide';
    const selected = group.id === currentCategory;
    if (group.state === 'available') {
      return (
        <button key={group.id} type="button" aria-pressed={selected}
          className={`${layout} cursor-pointer ${selected ? 'font-semibold' : 'text-white/45'}`}
          style={selected ? { color: group.activeText } : undefined}
          onClick={() => { scrollToCard(group.cards[0].index); actions?.preparePreviews(group.id); }}>
          {group.label}
        </button>
      );
    }
    if (group.state === 'failed' && actions) {
      return (
        <button key={group.id} type="button" className={`${layout} cursor-pointer text-red-400/75`}
          onClick={() => actions.retryCategory(group.id)}>{group.label} ↻</button>
      );
    }
    return <span key={group.id} className={`${layout} ${readOnly ? 'text-white/45' : 'text-white/[0.14]'}`}>{group.label}</span>;
  });

  let row;
  switch (state) {
    case 'loading':
    case 'visitor-empty':
      row = Array.from({ length: state === 'loading' ? 6 : emptyCardCount }, (_, index) =>
        <EmptyTipPill key={index} isDesktop={isDesktop} loading={state === 'loading'} />);
      break;
    case 'empty':
      row = actions && <ReloadTips onClick={actions.retryAll} />;
      break;
    case 'content':
      row = (
        <>
          {categories.map(group => group.cards.length > 0 && (
            <div key={group.id} className="flex shrink-0 items-stretch gap-2">
              {group.cards.map(card => {
                const selected = previewingIndex === card.index && card.preview.kind === 'image';
                return (
                  <div key={card.index} ref={node => {
                    if (node) cardRefs.current.set(card.index, node);
                    else cardRefs.current.delete(card.index);
                  }}>
                    <TipPill card={card} isDesktop={isDesktop} isEditing={isEditing} selected={selected}
                      onChoose={() => chooseCard(card, selected)} onCommit={selected ? actions?.commit : undefined} />
                  </div>
                );
              })}
              {group.more !== 'hidden' && actions && <MoreTips category={group} isDesktop={isDesktop}
                disabled={isEditing} onClick={() => actions.loadMore(group.id)} />}
            </div>
          ))}
          {fetching && count < 6 && (
            <div className={`mkr-liquid-placeholder mkr-liquid-placeholder-passive grid w-[60px] shrink-0 place-items-center rounded-2xl border border-fuchsia-500/10 ${tipPillSize(isDesktop).height}`}>
              <TipLoadingDots className="bg-fuchsia-400/40" />
            </div>
          )}
        </>
      );
      break;
  }
  return (
    <PillCarousel testId="tips-bar" isDesktop={isDesktop} toolbar={toolbar} scrollRef={scrollRef}
      scrollable={state === 'content'} onScroll={handleScroll} busy={fetching}>
      {row}
    </PillCarousel>
  );
}
