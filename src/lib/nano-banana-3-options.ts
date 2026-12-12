export const NANO_BANANA_3_SVG_MAX_BYTES = 50 * 1024 * 1024;

export const NANO_BANANA_3_ID = 'gemini-3';
export const NANO_BANANA_3_MODEL = 'gemini-nano-banana-3';
export const NANO_BANANA_3_TASKS = ['upscale', 'layers', 'depth', 'normal'] as const;
export type NanoBanana3Task = typeof NANO_BANANA_3_TASKS[number];

export const NANO_BANANA_3_RESOLUTIONS = ['1K', '2K', '4K', '8K'] as const;
const IMAGE_TOKENS: Record<string, number> = { '1K': 1120, '2K': 1680, '4K': 3780, '8K': 11340 };
export const NANO_BANANA_3_RATES = { input: 1.5, image: 30, text: 7.5 };

/** Conservative launch range within Google's approximately 0.26–4.2 MP custom canvas contract. */
export function nanoBanana3Canvas(size?: string) {
  const match = /^(\d{2,5})x(\d{2,5})$/i.exec(size ?? '');
  if (!match) return undefined;
  const width = Number(match[1]);
  const height = Number(match[2]);
  const area = width * height;
  return area >= 512 ** 2 && area <= 2048 ** 2 && width / height >= 1 / 8 && width / height <= 8
    ? { width, height, area }
    : undefined;
}

export function nanoBanana3OutputTokens(size: string) {
  const canvas = nanoBanana3Canvas(size);
  return IMAGE_TOKENS[size] ?? IMAGE_TOKENS[canvas && canvas.area > 1024 ** 2 ? '2K' : '1K'];
}
