import { getAvailableFonts } from '@remotion/google-fonts';
import {
  collectRemotionFontFamilyCandidates,
  prepareRemotionFontCode,
  REMOTION_FONT_CATALOG,
  REMOTION_FONT_CATALOG_VERSION,
  UnsupportedRemotionFontError,
} from '@/remotion/font-catalog';

let googleFontNames: Map<string, string> | null = null;

function googleFontName(candidate: string): string | undefined {
  googleFontNames ??= new Map(
    getAvailableFonts().map((font) => [font.fontFamily.toLowerCase(), font.fontFamily]),
  );
  return googleFontNames.get(candidate.trim().toLowerCase());
}

/**
 * Run the renderer's preparation against the pinned catalog and on-demand
 * Google Fonts without fetching a manifest. The Agent sees all diagnostics.
 * Only an explicit family rejection blocks a new export.
 */
export function checkRemotionFonts(design: {
  code?: unknown;
  props?: unknown;
  fontSubstitutions?: unknown;
}): { warnings: string[]; unsupportedFont?: UnsupportedRemotionFontError } {
  if (typeof design.code !== 'string' || !design.code) return { warnings: [] };
  const props = design.props && typeof design.props === 'object'
    ? design.props as Record<string, unknown>
    : undefined;
  const substitutions = design.fontSubstitutions && typeof design.fontSubstitutions === 'object'
    ? design.fontSubstitutions as Record<string, string>
    : undefined;
  try {
    const families = new Set(REMOTION_FONT_CATALOG.map(({ family }) => family));
    for (const candidate of collectRemotionFontFamilyCandidates({ code: design.code, props, substitutions })) {
      const family = googleFontName(candidate);
      if (family) families.add(family);
    }
    const { warnings } = prepareRemotionFontCode({
      code: design.code,
      props,
      substitutions,
      manifest: {
        version: REMOTION_FONT_CATALOG_VERSION,
        faces: [...families].map((family) => ({ family })),
      },
    });
    return { warnings };
  } catch (error) {
    return {
      warnings: [error instanceof Error ? error.message : String(error)],
      unsupportedFont: error instanceof UnsupportedRemotionFontError ? error : undefined,
    };
  }
}

export function remotionFontWarnings(design: Parameters<typeof checkRemotionFonts>[0]): string[] {
  return checkRemotionFonts(design).warnings;
}

export function remotionFontWarningText(design: Parameters<typeof checkRemotionFonts>[0]): string {
  const warnings = remotionFontWarnings(design);
  if (warnings.length === 0) return '';
  return `\n\nFont check (fix before publishing):\n${warnings.map((warning) => `- ${warning}`).join('\n')}`;
}
