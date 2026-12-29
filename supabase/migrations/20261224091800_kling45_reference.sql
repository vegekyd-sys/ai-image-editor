-- fal kling/v4.5-preview/{reference-to-video,draft-to-video}, 2026-12-24.
-- Preserve admin overrides, existing reservation quotes and EvoLink prices.
UPDATE public.media_pricing AS p
SET output_usd_per_second = rates.new_rate, updated_at = now()
FROM (VALUES
  ('480p', 0.049, 0.066),
  ('1080p', 0.197, 0.246)
) AS rates(resolution, old_rate, new_rate)
WHERE p.id = 'video:kling-4.5:' || rates.resolution || ':generate'
  AND p.model_id = 'kling-4.5'
  AND p.output_usd_per_second = rates.old_rate;
