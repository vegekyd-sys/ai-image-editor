-- EvoLink Standard, 2026-12-21. Match the original seed rates only.
-- Retain operator changes to markup and availability. Flash has no content_filter parameter.
UPDATE public.media_pricing AS p
SET output_usd_per_second = r.base,
    video_reference_usd_per_second = r.ref,
    unfiltered_multiplier = 1.1,
    updated_at = now()
FROM (VALUES
  ('720p', 0.313, 0.191, 0.293, 0.176),
  ('1080p', 0.781, 0.475, 0.721, 0.434),
  ('4k', 1.250, 0.766, 1.164, 0.716)
) AS r(res, old_base, old_ref, base, ref)
WHERE p.kind = 'video' AND p.model_id = 'seedance-2.6'
  AND p.resolution = r.res AND p.operation IN ('generate', 'edit', 'extend')
  AND p.output_usd_per_second = r.old_base AND p.video_reference_usd_per_second = r.old_ref
  AND p.unfiltered_multiplier = 1;
