-- fal meta/muse-video-2 charges for processed input and new output seconds.
INSERT INTO public.media_pricing (
  id, kind, model_id, resolution, operation, output_usd_per_second,
  input_usd_per_second, input_usd_per_image, free_image_references, markup, unfiltered_multiplier
)
SELECT 'video:muse-video-2:720p:' || mode.operation,
       'video', 'muse-video-2', '720p', mode.operation, 0.08, 0.08, 0, 20, 2, 1
FROM (VALUES ('generate'), ('edit'), ('extend')) AS mode(operation)
ON CONFLICT (id) DO NOTHING;
