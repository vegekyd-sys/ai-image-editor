import type { TokenRate } from './token-rates';
import { CLASSIC_NANO_MODEL, CLASSIC_NANO_RATES, TIPS_MODEL } from '../nano-banana-routing';
import { NANO_BANANA_3_RATES } from '../nano-banana-3-options';

// Match the additive migration on an isolated Preview before promotion.
// Never replace an existing row (including a disabled one) or mask a DB error.
export function withNanoPreviewRates(rows: TokenRate[]): TokenRate[] {
  const rates = [...rows];
  for (const prefix of ['', 'google/']) {
    const label = prefix ? 'OpenRouter ' : '';
    const add = (model: string, name: string, input: number, output: number) => {
      const model_id = prefix + model;
      if (!rows.some(row => row.model_id === model_id)) {
        rates.push({ model_id, display_name: label + name, input_per_1m: input, output_per_1m: output,
          markup: 2, is_active: true, updated_at: 'nano-flash-ga-preview-v1' });
      }
    };
    add(CLASSIC_NANO_MODEL, 'Nano Banana 2', CLASSIC_NANO_RATES.input, CLASSIC_NANO_RATES.image);
    add(CLASSIC_NANO_MODEL + ':text', 'Nano Banana 2 Text', CLASSIC_NANO_RATES.input, CLASSIC_NANO_RATES.text);
    add(TIPS_MODEL + ':text', 'Nano Banana 3 Text', NANO_BANANA_3_RATES.input, NANO_BANANA_3_RATES.text);
  }
  return rates.filter(row => row.is_active);
}
