-- fal meta/muse-video-2 charges for processed input and new output seconds.
INSERT INTO public.media_pricing (
  id, kind, model_id, resolution, operation, output_usd_per_second,
  input_usd_per_second, input_usd_per_image, free_image_references, markup, unfiltered_multiplier
)
VALUES
('video:muse-video-2:720p:generate', 'video', 'muse-video-2', '720p', 'generate', 0.08, 0.08, 0, 20, 2, 1),
('video:muse-video-2:720p:edit', 'video', 'muse-video-2', '720p', 'edit', 0.08, 0.08, 0, 20, 2, 1),
('video:muse-video-2:720p:extend', 'video', 'muse-video-2', '720p', 'extend', 0.08, 0.08, 0, 20, 2, 1)
ON CONFLICT (id) DO NOTHING;
