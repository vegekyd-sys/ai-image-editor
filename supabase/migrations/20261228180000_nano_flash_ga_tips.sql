-- Add before promoting the Preview. Keep existing operational prices,
-- disabled rows, legacy statements and in-flight settlements intact.
INSERT INTO public.token_rates
  (model_id, display_name, input_per_1m, output_per_1m, markup, is_active)
VALUES
  ('gemini-3.1-flash-image', 'Nano Banana 2', 0.50, 60, 2, true),
  ('google/gemini-3.1-flash-image', 'OpenRouter Nano Banana 2', 0.50, 60, 2, true),
  ('gemini-3.1-flash-image:text', 'Nano Banana 2 Text', 0.50, 3, 2, true),
  ('google/gemini-3.1-flash-image:text', 'OpenRouter Nano Banana 2 Text', 0.50, 3, 2, true),
  ('gemini-nano-banana-3:text', 'Nano Banana 3 Text', 1.50, 7.50, 2, true),
  ('google/gemini-nano-banana-3:text', 'OpenRouter Nano Banana 3 Text', 1.50, 7.50, 2, true)
ON CONFLICT (model_id) DO NOTHING;
