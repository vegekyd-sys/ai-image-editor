import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { bundle } from '@remotion/bundler';
import { openBrowser, renderMedia, renderStill, selectComposition } from '@remotion/renderer';
import { REMOTION_FONT_CATALOG_VERSION } from '../../src/remotion/font-catalog';
import { designProps, durationInFrames, fps, shortCueEnd, shortCueStart, subtitleComposition } from './subtitle-interpolation-fixture';

async function main() {
  const out = await mkdtemp(path.join(tmpdir(), 'makaron-subtitle-interpolation-'));
  const serveUrl = await bundle({
    entryPoint: path.resolve('src/remotion/index.tsx'),
    outDir: path.join(out, 'bundle'),
    publicDir: path.join(out, 'no-public-assets'),
    enableCaching: false,
  });
  const browserExecutable = process.env.REMOTION_BROWSER_EXECUTABLE;
  assert.ok(browserExecutable, 'Set REMOTION_BROWSER_EXECUTABLE to a local Chrome executable');
  const browserOptions = { browserExecutable, chromeMode: 'chrome-for-testing' as const };
  const browser = await openBrowser('chrome', browserOptions);
  const common = { serveUrl, puppeteerInstance: browser, ...browserOptions };
  const fontManifestUrl = 'data:application/json,' + encodeURIComponent(JSON.stringify({ version: REMOTION_FONT_CATALOG_VERSION, faces: [] }));
  const rangeError = /inputRange must be strictly monotonically increasing but got \[0,4,4,8\]/;

  try {
    for (const repaired of [false, true]) {
      const inputProps = { code: subtitleComposition(repaired), designProps, durationInFrames, fps, width: 320, height: 180, fontManifestUrl };
      const composition = await selectComposition({ ...common, id: 'dynamic-design', inputProps });
      const render = { ...common, composition, inputProps };
      const still = (frame: number, name: string) => renderStill({ ...render, frame, imageFormat: 'png', output: path.join(out, `${name}.png`) });
      const mp4 = (name: string) => renderMedia({ ...render, codec: 'h264', concurrency: 1, muted: true, outputLocation: path.join(out, `${name}.mp4`) });
      if (!repaired) {
        await still(50, 'original-middle');
        await assert.rejects(() => still(shortCueStart, 'original-short'), rangeError);
        await assert.rejects(() => mp4('original'), rangeError);
        console.log('Original: middle preview succeeded, short cue preview and MP4 failed with [0,4,4,8].');
        continue;
      }
      await still(shortCueStart, 'repaired-short-first');
      await still(shortCueEnd - 1, 'repaired-short-last');
      await mp4('repaired');
      console.log(path.join(out, 'repaired.mp4'));
    }
  } finally {
    await browser.close({ silent: true });
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
