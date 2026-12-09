/** The same pose is used by a live gesture and by the persisted Remotion composition. */
export function svgLayerTransform(
  origin: readonly number[],
  position?: { x: number; y: number },
  scale?: { w: number; h: number },
): string | undefined {
  if (!position && !scale) return undefined;
  const [x, y] = origin;
  const tx = Number.isFinite(position?.x) ? position!.x : 0;
  const ty = Number.isFinite(position?.y) ? position!.y : 0;
  const sx = Number.isFinite(scale?.w) ? scale!.w : 1;
  const sy = Number.isFinite(scale?.h) ? scale!.h : 1;
  return `translate(${tx} ${ty}) translate(${x} ${y}) scale(${sx} ${sy}) translate(${-x} ${-y})`;
}
