import type { TipCategory } from './tips-presentation';

interface SnapshotTipsActivity {
  pending: number;
  failed: ReadonlySet<TipCategory>;
  more: ReadonlyMap<TipCategory, number>;
}

const idle: SnapshotTipsActivity = { pending: 0, failed: new Set(), more: new Map() };

type TipsActivityEvent = { snapshotId: string } & (
  | { type: 'start'; category?: TipCategory }
  | { type: 'finish' }
  | { type: 'fail' | 'start-more' | 'finish-more'; category: TipCategory }
);

export function tipsActivityReducer(
  state: ReadonlyMap<string, SnapshotTipsActivity>,
  event: TipsActivityEvent,
) {
  const current = state.get(event.snapshotId) ?? idle;
  let next: SnapshotTipsActivity;
  switch (event.type) {
    case 'start': {
      const failed = new Set(event.category ? current.failed : []);
      if (event.category) failed.delete(event.category);
      next = { ...current, pending: current.pending + 1, failed };
      break;
    }
    case 'finish':
      next = { ...current, pending: Math.max(0, current.pending - 1) };
      break;
    case 'fail':
      next = { ...current, failed: new Set([...current.failed, event.category]) };
      break;
    case 'start-more':
    case 'finish-more': {
      const more = new Map(current.more);
      const pending = (more.get(event.category) ?? 0) + (event.type === 'start-more' ? 1 : -1);
      if (pending > 0) more.set(event.category, pending);
      else more.delete(event.category);
      next = { ...current, more };
      break;
    }
  }

  const updated = new Map(state);
  if (next.pending || next.failed.size || next.more.size) updated.set(event.snapshotId, next);
  else updated.delete(event.snapshotId);
  return updated;
}
