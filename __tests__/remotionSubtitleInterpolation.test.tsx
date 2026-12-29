import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { interpolate } from 'remotion';
import { describe, expect, it } from 'vitest';
import { validateDesign } from '@/lib/design-harness';
import { compileDynamicDesignComponent } from '@/remotion/DynamicDesign';
import { designProps, durationInFrames, fps, shortCueEnd, shortCueStart, subtitleComposition } from '../benchmarks/remotion-parity/subtitle-interpolation-fixture';

function compileFixture(repaired: boolean) {
  let frame = 0;
  const draft = {
    code: subtitleComposition(repaired),
    props: designProps,
    animation: { fps, durationInSeconds: durationInFrames / fps },
  };
  expect(validateDesign(draft)).toBeNull();
  const Component = compileDynamicDesignComponent(draft.code, {
    React,
    interpolate,
    useCurrentFrame: () => frame,
  });
  if (!Component) throw new Error('Failed to compile subtitle fixture');
  return (targetFrame: number) => {
    frame = targetFrame;
    return renderToStaticMarkup(<Component {...designProps} />);
  };
}

describe('Remotion subtitle interpolation', () => {
  it('passes a middle-frame sample and fails as the eight-frame cue mounts', () => {
    const original = compileFixture(false);
    expect(original(50)).not.toContain('data-caption');
    expect(() => original(shortCueStart)).toThrow('inputRange must be strictly monotonically increasing but got [0,4,4,8]');
    expect(() => original(shortCueEnd - 1)).toThrow('[0,4,4,8]');
  });

  it('evaluates every frame after shortening the fades and preserves normal cues and other motion', () => {
    const original = compileFixture(false);
    const repaired = compileFixture(true);
    const repairedFrames = Array.from({ length: durationInFrames }, (_, frame) => repaired(frame));
    const opacity = (frame: number) => Number(repairedFrames[frame].match(/data-caption="true"[^>]*opacity:([\d.]+)/)?.[1]);
    const [normal, short, shorter, twoFrames, oneFrame] = designProps.cues;

    for (let frame = normal.start; frame < normal.end; frame++) {
      expect(repairedFrames[frame]).toBe(original(frame));
    }
    for (const cue of [short, shorter, twoFrames, oneFrame]) {
      expect(repairedFrames[cue.start - 1]).not.toContain(cue.text);
      for (let frame = cue.start; frame < cue.end; frame++) {
        expect(repairedFrames[frame]).toContain(cue.text);
      }
      expect(repairedFrames[cue.end]).not.toContain(cue.text);
    }
    expect(opacity(shortCueStart)).toBe(0);
    expect(opacity(shortCueStart + 3)).toBe(1);
    expect(opacity(shortCueEnd - 1)).toBeCloseTo(1 / 3);
    expect(opacity(twoFrames.start)).toBe(1);
    expect(opacity(twoFrames.end - 1)).toBe(1);
    expect(opacity(oneFrame.start)).toBe(1);
    for (const frame of [0, 25, 50, 99]) {
      expect(repairedFrames[frame]).toBe(original(frame));
    }
  });
});
