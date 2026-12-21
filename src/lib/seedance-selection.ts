// Natural-language choices only. The stored/API model ID "seedance" still identifies 2.0.
export const SEEDANCE_SELECTION = 'When a user asks for Seedance without a version or tier, choose seedance-2.6-flash at 720p. For an explicit Seedance Mature Mode request without a tier, use seedance-2.6 standard at 720p instead. Flash has no Mature Mode. If Flash is explicitly selected, ask before switching. Honor explicit models and sizes. Use 1080p only when explicitly selected or required for delivery. For Seedance 2.5 without a tier or size, explicitly pass seedance-2.5-eco and 720p. The literal ID seedance is legacy 2.0.'

export const SEEDANCE_FILTER_GUIDANCE = 'Seedance 2.5 and 2.6 Standard only. Default true. Set false only when the user explicitly requests Mature Mode for this job or confirms its retry (+10%). Never infer consent from the subject, style, an earlier job or a moderation failure. Omit on Flash and other models.'

/** Only a literal false opts into the paid provider mode. */
export function seedanceContentFilter(model: string | undefined, value?: boolean) {
  return model === 'seedance-2.6' || model === 'seedance-2.5' || model === 'seedance-2.5-eco'
    ? value !== false : undefined
}

export const SEEDANCE_RETAKE_FILTER_GUIDANCE = 'For Seedance 2.6 Standard Retake only. Default true. Set false only for an explicit Mature Mode request or confirmed retry (+10%).'
