-- MioRouter, USD per second. Video inputs are counted separately, including fractional seconds.
INSERT INTO public.media_pricing (
  id, kind, model_id, resolution, operation, output_usd_per_second,
  input_usd_per_second, input_usd_per_image, free_image_references, markup, unfiltered_multiplier
)
SELECT 'video:' || model || ':' || tier || ':generate', 'video', model, tier,
       'generate', output_rate, input_rate, 0, 7, 2, 1
FROM (VALUES
  ('redberry-1.0', '480p', .053, .053),
  ('redberry-1.0', '720p', .106, .106),
  ('redberry-1.0', '1080p', .212, .212),
  ('redberry-1.0-turbo', '480p', .072, .043),
  ('redberry-1.0-turbo', '720p', .148, .089),
  ('redberry-1.0-turbo', '1080p', .296, .178),
  ('redberry-1.0-turbo', '4k', .54, .328),
  ('redberry-1.0-turbo', '4k-hdr', .625, .328)
) AS prices(model, tier, output_rate, input_rate)
ON CONFLICT (id) DO NOTHING;
