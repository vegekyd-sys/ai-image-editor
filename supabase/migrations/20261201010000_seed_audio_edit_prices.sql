-- EvoLink public tariffs, 2026-11-30. Separation is metered over all output tracks.
INSERT INTO public.media_pricing (id, kind, model_id, resolution, operation, output_usd_per_second)
SELECT 'audio:' || model || ':default:generate', 'audio', model, 'default', 'generate', rate
FROM (VALUES
  ('evolink-seed-audio-1.5-video-to-audio', 0.015),
  ('evolink-seed-audio-1.5-video-dubbing', 0.010),
  ('evolink-seed-audio-1.5-audio-separation', 0.0008588235294117647)
) AS rates(model, rate)
ON CONFLICT (id) DO NOTHING;
