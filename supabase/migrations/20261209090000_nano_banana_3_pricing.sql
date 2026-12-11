-- Final debit uses separately metered Google image, text and thinking usage.
-- A zero token tariff forces callers to provide the computed supplier cost.
INSERT INTO public.token_rates (
  model_id, display_name, input_per_1m, output_per_1m,
  cache_read_per_1m, cache_write_per_1m, markup, is_active
) VALUES ('gemini-nano-banana-3', 'Nano Banana 3', 0, 0, 0, 0, 2, true)
ON CONFLICT (model_id) DO NOTHING;
