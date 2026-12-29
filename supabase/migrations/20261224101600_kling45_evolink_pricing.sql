-- https://evolink.ai/kling-4-5-preview (2026-12-24), USD per output second.
-- Preserve operator overrides, old fal promotions and existing reservation quotes.
UPDATE public.media_pricing AS p
SET output_usd_per_second = v.new_rate, updated_at = now()
FROM (VALUES
  ('480p', 0.0441, 0.0594),
  ('1080p', 0.1773, 0.2214)
) AS v(resolution, old_rate, new_rate)
WHERE p.id = 'video:kling-4.5-evolink:' || v.resolution || ':generate'
  AND p.model_id = 'kling-4.5-evolink'
  AND p.output_usd_per_second = v.old_rate;
