-- GPT-6.3 Astra Standard short-context prices, USD per million tokens.
-- Long-context pricing is applied per provider request.
-- https://developers.openai.com/api/docs/models/gpt-6.3-astra
INSERT INTO public.token_rates (
  model_id, display_name, input_per_1m, output_per_1m,
  cache_read_per_1m, cache_write_per_1m, markup, is_active
) VALUES
  ('gpt-6.3-astra', 'GPT-6.3 Astra', 8.00, 40.00, 0.40, 10.00, 2.0, true),
  ('openai/gpt-6.3-astra', 'GPT-6.3 Astra (OpenRouter)', 8.00, 40.00, 0.40, 10.00, 2.0, true)
ON CONFLICT (model_id) DO UPDATE SET
  display_name = EXCLUDED.display_name,
  input_per_1m = EXCLUDED.input_per_1m,
  output_per_1m = EXCLUDED.output_per_1m,
  cache_read_per_1m = EXCLUDED.cache_read_per_1m,
  cache_write_per_1m = EXCLUDED.cache_write_per_1m,
  markup = EXCLUDED.markup,
  is_active = EXCLUDED.is_active;
