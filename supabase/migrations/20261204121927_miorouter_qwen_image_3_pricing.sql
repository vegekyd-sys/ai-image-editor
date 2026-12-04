-- MioRouter charges per image. The adapter supplies cost based on its usage
-- receipt and the supplier rate card. These rows control Makaron's markup.
BEGIN;

INSERT INTO public.token_rates (
  model_id, display_name, input_per_1m, output_per_1m,
  cache_read_per_1m, cache_write_per_1m, markup, is_active
) VALUES
  ('qwen-image-3.0', 'Qwen Image 3.0', 0, 0, 0, 0, 2, true),
  ('qwen-image-3.0-pro', 'Qwen Image 3.0 Pro', 0, 0, 0, 0, 2, true)
ON CONFLICT (model_id) DO NOTHING;

DO $$
BEGIN
  IF (
    SELECT count(*) FROM public.token_rates
    WHERE model_id IN ('qwen-image-3.0', 'qwen-image-3.0-pro')
      AND is_active AND markup > 0 AND markup < 'Infinity'::numeric
      AND input_per_1m = 0 AND output_per_1m = 0
  ) <> 2 THEN
    RAISE EXCEPTION 'MioRouter Qwen Image 3.0 requires two active provider-cost pricing rows';
  END IF;
END
$$;

COMMIT;
