import { z } from 'zod';

export const independentSvgPartsSchema = z.array(z.object({
  id: z.string().regex(/^layer-[a-z][a-z0-9-]{0,49}$/),
  label: z.string().trim().min(1).max(100),
})).max(8);

export function describeIndependentSvgParts(parts: ReadonlyArray<{ id: string; label: string }>) {
  return parts.length
    ? ['Place each independently movable part once within its intended parent group. Use these exact SVG group IDs and keep their original lower paint slots clean:',
      ...parts.map(({ id, label }) => `${id} — ${label}`)].join('\n')
    : '';
}
