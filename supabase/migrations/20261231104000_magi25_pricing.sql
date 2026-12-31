-- https://evolink.ai/magi-2-5#pricing
-- Output and measured video input have independent rates. Images/audio are free.
INSERT INTO public.media_pricing
  (id, kind, model_id, resolution, operation, output_usd_per_second, input_usd_per_second, free_image_references)
VALUES
  ('video:magi-2.5:1080p:generate', 'video', 'magi-2.5', '1080p', 'generate', 0.08, 0.05, 50)
ON CONFLICT (id) DO NOTHING;
