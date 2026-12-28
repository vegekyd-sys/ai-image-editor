import { NANO_BANANA_3_ID, NANO_BANANA_3_MODEL } from './nano-banana-3-options';

// A deployment can still have the retired IMAGE_MODEL or separate Tips overrides.
// They must never change which generation the public IDs select.
export const CLASSIC_NANO_MODEL = 'gemini-3.1-flash-image';
export const CLASSIC_NANO_RATES = { input: 0.5, image: 60, text: 3 };
export const CLASSIC_NANO_ROUTER_MODEL = `google/${CLASSIC_NANO_MODEL}`;
export const CLASSIC_PROVIDER = process.env.AI_PROVIDER === 'google' ? 'google' : 'openrouter';
export const TIPS_IMAGE_ID = NANO_BANANA_3_ID;
export const TIPS_MODEL = NANO_BANANA_3_MODEL;
export function getTipsTextProvider() {
  return process.env.TIPS_PROVIDER === 'openrouter' ? 'openrouter' : 'google';
}

export function tipsTextBillingId(provider: 'google' | 'openrouter' = getTipsTextProvider()) {
  return `${provider === 'openrouter' ? 'google/' : ''}${TIPS_MODEL}:text`;
}

export function getClassicImageBillingId() {
  return CLASSIC_PROVIDER === 'openrouter' ? CLASSIC_NANO_ROUTER_MODEL : CLASSIC_NANO_MODEL;
}
