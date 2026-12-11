import { CATEGORIES } from '@/lib/categories';
import type { Tip } from '@/types';

export type TipCategory = Tip['category'];
export type TipPreview = { kind: 'image'; source: string }
  | { kind: 'preparing' | 'queued' | 'generating' | 'failed' | 'suggestion' };

export interface PresentedTip {
  tip: Tip;
  index: number;
  preview: TipPreview;
}

export interface PresentedTipCategory {
  id: TipCategory;
  label: string;
  activeBg: string;
  activeText: string;
  cards: PresentedTip[];
  state: 'available' | 'failed' | 'unavailable';
  more: 'hidden' | 'ready' | 'loading';
}

function presentPreview(tip: Tip): TipPreview {
  if (!tip.editPrompt) return { kind: 'preparing' };
  if (tip.previewDisplayImage) return { kind: 'image', source: tip.previewDisplayImage };
  if (tip.previewStatus === 'done' && tip.previewImage) return { kind: 'image', source: tip.previewImage };
  switch (tip.previewStatus) {
    case 'pending': return { kind: 'queued' };
    case 'generating': return { kind: 'generating' };
    case 'error': return { kind: 'failed' };
    default: return { kind: 'suggestion' };
  }
}

export function presentTips({
  tips, readOnly, loading, failedCategories, moreRequests,
}: {
  tips: readonly Tip[];
  readOnly: boolean;
  loading: boolean;
  failedCategories?: ReadonlySet<TipCategory>;
  moreRequests?: ReadonlyMap<TipCategory, number>;
}) {
  const byCategory = new Map<TipCategory, PresentedTip[]>();
  tips.forEach((tip, index) => {
    const preview = presentPreview(tip);
    if (readOnly && preview.kind !== 'suggestion' && preview.kind !== 'image') return;
    const card = { tip, index, preview };
    const cards = byCategory.get(tip.category);
    if (cards) cards.push(card);
    else byCategory.set(tip.category, [card]);
  });
  const categories = CATEGORIES.map(({ id, ...meta }): PresentedTipCategory => {
    const category = id as TipCategory;
    const cards = byCategory.get(category) ?? [];
    return {
      id: category,
      ...meta,
      cards,
      state: cards.length ? 'available' : !readOnly && failedCategories?.has(category) ? 'failed' : 'unavailable',
      more: !cards.length || readOnly ? 'hidden' : moreRequests?.has(category) ? 'loading' : 'ready',
    };
  });
  const count = categories.reduce((sum, category) => sum + category.cards.length, 0);
  const fetching = !readOnly && loading;
  const state = count ? 'content' : readOnly ? 'visitor-empty' : fetching ? 'loading' : 'empty';
  return { categories, state, fetching, count, readOnly };
}

export type TipsPresentation = ReturnType<typeof presentTips>;
