import React from 'react';
import { render } from '@testing-library/react';
import { Player } from '@remotion/player';
import { expect, it, vi } from 'vitest';
import { evalRemotionJSX } from '@/lib/evalRemotionJSX';
import { fixedSpringTailCard, springTailCard } from './fixtures/remotionSpringTailCard';

const badgeUrl = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="36" height="36"><rect width="36" height="36" fill="#73f041"/></svg>');

function player(code: string, frame: number) {
  const component = evalRemotionJSX(code);
  if (!component) throw new Error('Synthetic tail card did not compile');
  return <Player component={component} inputProps={{ badgeUrl }} initialFrame={frame}
    compositionWidth={320} compositionHeight={180} durationInFrames={450} fps={30}
    acknowledgeRemotionLicense errorFallback={({ error }) => <span>{error.message}</span>} />;
}

it('reproduces the late Remotion error and renders the corrected animated badge in the player', () => {
  const early = render(player(springTailCard.code, 0));
  expect(early.container.querySelector('img')).toBeNull();
  expect(early.queryByText(/Argument missing/)).toBeNull();
  early.unmount();

  const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const broken = render(player(springTailCard.code, 449));
    expect(broken.getByText('Argument missing for parameter "frame"')).toBeTruthy();
    broken.unmount();
  } finally {
    errorLog.mockRestore();
  }

  const start = render(player(fixedSpringTailCard.code, 420));
  expect(start.container.querySelector('img')?.style.transform).toBe('translateX(0px)');
  start.unmount();

  const end = render(player(fixedSpringTailCard.code, 449));
  expect(end.getByText('Synthetic tail card')).toBeTruthy();
  const badge = end.container.querySelector('img');
  expect(badge?.getAttribute('src')).toBe(badgeUrl);
  const offset = Number.parseFloat(badge?.style.transform.slice('translateX('.length) || '');
  expect(offset).toBeGreaterThan(15);
  end.unmount();
});
