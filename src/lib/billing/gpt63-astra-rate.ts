import type { TokenBreakdown, TokenRate } from './token-rates';

const LONG_CONTEXT_INPUT_TOKENS = 272_000;

export function isGpt63AstraBillingId(id: string): boolean {
  return id === 'gpt-6.3-astra' || id === 'openai/gpt-6.3-astra';
}

/** Long-context rates cover the whole provider request, including output. */
export function gpt63AstraRequestCostUsd(
  rate: Pick<TokenRate, 'input_per_1m' | 'output_per_1m' | 'cache_read_per_1m' | 'cache_write_per_1m'>,
  tokens: TokenBreakdown,
  provider: 'openai' | 'openrouter',
): number {
  const input = tokens.noCacheInput + tokens.cacheRead + tokens.cacheWrite;
  // OpenRouter expresses this override as an inclusive min_prompt_tokens.
  const long = provider === 'openrouter'
    ? input >= LONG_CONTEXT_INPUT_TOKENS
    : input > LONG_CONTEXT_INPUT_TOKENS;
  const inputUsd = tokens.noCacheInput * rate.input_per_1m
    + tokens.cacheRead * (rate.cache_read_per_1m ?? rate.input_per_1m)
    + tokens.cacheWrite * (rate.cache_write_per_1m ?? rate.input_per_1m);
  const outputUsd = tokens.output * rate.output_per_1m;
  return (inputUsd * (long ? 2 : 1) + outputUsd * (long ? 1.5 : 1)) / 1_000_000;
}
