import type { CatalogLocale } from './format';

/** The two screens languages the app ships, as the tags written to `settings.json`. */
export const UI_LANGUAGE_TAGS = ['en-US', 'es'] as const;
export type UiLanguageTag = (typeof UI_LANGUAGE_TAGS)[number];

/**
 * The picker options, in order. Labels are endonyms: they never change with the UI language, so
 * each `labelKey` names a catalog key whose text is the same in every locale.
 */
export const UI_LANGUAGE_OPTIONS: readonly {
  readonly tag: UiLanguageTag;
  readonly locale: CatalogLocale;
  readonly labelKey: 'Settings_LanguageEnglish' | 'Settings_LanguageSpanish';
}[] = [
  { tag: 'en-US', locale: 'en', labelKey: 'Settings_LanguageEnglish' },
  { tag: 'es', locale: 'es', labelKey: 'Settings_LanguageSpanish' },
];

const isBlank = (value: string | null | undefined): value is null | undefined | '' =>
  value === null || value === undefined || value.trim() === '';

/** A tag may be written with an underscore (`es_ES`); treat it like the hyphen form. */
const hyphenated = (tag: string): string => tag.trim().replaceAll('_', '-');

const primarySubtag = (tag: string): string => hyphenated(tag).split('-')[0] ?? '';

/**
 * The first available tag whose primary subtag equals the candidate's, ignoring case. The
 * available tag is returned as written (`es-ES` against `[en-US, es]` gives `es`).
 */
export function matchPrimarySubtag(
  candidate: string | null | undefined,
  available: readonly string[],
): string | null {
  if (isBlank(candidate)) return null;
  const wanted = primarySubtag(candidate).toLowerCase();
  return available.find((tag) => primarySubtag(tag).toLowerCase() === wanted) ?? null;
}

/**
 * The language of the screens: the saved choice when there is one, else the first OS language we
 * ship (matched by primary subtag), else English. Never writes anything.
 */
export function resolveUiLanguage(
  uiLanguage: string | null | undefined,
  osLanguages: readonly string[],
): UiLanguageTag {
  const available: readonly string[] = UI_LANGUAGE_TAGS;
  const saved = matchPrimarySubtag(uiLanguage, available);
  if (saved !== null) return saved as UiLanguageTag;
  if (isBlank(uiLanguage)) {
    for (const os of osLanguages) {
      const matched = matchPrimarySubtag(os, available);
      if (matched !== null) return matched as UiLanguageTag;
    }
  }
  return 'en-US';
}

export function localeOfUiTag(tag: UiLanguageTag): CatalogLocale {
  return tag === 'es' ? 'es' : 'en';
}
