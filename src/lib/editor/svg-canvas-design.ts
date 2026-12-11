import type { DesignPayload } from '@/types';

export const SVG_CANVAS_CODE_MARKER = '/* makaron-nano-banana-svg-canvas-v1 */';
export const SVG_CANVAS_ORIGINAL_PROP = '_originalSvgUrl';
export const SVG_CANVAS_DESCRIPTION = 'Nano Banana 3 SVG canvas';

export function isSvgCanvasDesign(design?: DesignPayload | null): boolean {
  return design?.code?.startsWith(SVG_CANVAS_CODE_MARKER) === true && design.props?._canvasSizing === 'fixed';
}
