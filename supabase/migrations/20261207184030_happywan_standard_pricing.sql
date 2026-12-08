-- Alibaba Model Studio Singapore HappyWan Standard bills input and output video seconds at the same rate.
INSERT INTO public.media_pricing (
  id, kind, model_id, resolution, operation, output_usd_per_second,
  input_usd_per_second, input_usd_per_image, free_image_references, markup, unfiltered_multiplier
)
SELECT 'video:happywan:' || tier.resolution || ':' || mode.operation,
       'video', 'happywan', tier.resolution, mode.operation, tier.rate,
       tier.rate, 0, 50, 2, 1
FROM (VALUES ('480p', 0.05), ('720p', 0.10), ('1080p', 0.20)) AS tier(resolution, rate)
CROSS JOIN (VALUES ('generate'), ('edit'), ('extend')) AS mode(operation)
ON CONFLICT (id) DO NOTHING;
