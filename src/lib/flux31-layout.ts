import { z } from 'zod';

const coordinate = z.number().finite().min(0).max(1);
const box = z.object({
  x_min: coordinate, y_min: coordinate, x_max: coordinate, y_max: coordinate,
}).strict().refine(b => b.x_min < b.x_max && b.y_min < b.y_max, 'Box edges must enclose a positive area.');

export const flux31BoundingBoxesSchema = z.array(z.object({
  label: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).max(64).optional(),
  description: z.string().trim().min(1).max(500),
  box: box.optional(),
  source_image_index: z.number().int().min(0).max(9).optional(),
  source_box: box.optional(),
  target_box: box.optional(),
}).strict().superRefine((item, ctx) => {
  const editing = item.source_image_index !== undefined || !!item.source_box || !!item.target_box;
  if ((item.box && editing) || (!item.box && (!item.source_box || item.source_image_index === undefined))) {
    ctx.addIssue({ code: 'custom', message: 'Use box for placement, or source_image_index and source_box with an optional target_box for an edit.' });
  }
})).min(1).max(32);

export type Flux31BoundingBoxes = z.infer<typeof flux31BoundingBoxesSchema>;
