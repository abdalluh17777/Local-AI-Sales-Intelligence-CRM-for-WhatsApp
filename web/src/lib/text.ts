/** Up to two initials for avatars. */
export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const [first = "?", second] = parts;
  return (second ? first.charAt(0) + second.charAt(0) : first.slice(0, 2)).toUpperCase();
}

const DIACRITICS = /[ؐ-ًؚ-ٰٟۖ-ۭـ]/g;
const ARABIC_INDIC = /[٠-٩۰-۹]/g;

/**
 * Client-side Arabic normalisation for filtering short local lists (palette actions): removes diacritics and
 * tatweel, unifies alef forms, ya/alef maqsura, ta marbuta/ha, converts Arabic-Indic digits, lower-cases Latin.
 * (Server search does its own normalisation.)
 */
export function normalizeArabic(text: string): string {
  return text
    .replace(DIACRITICS, "")
    .replace(/[إأآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .replace(ARABIC_INDIC, (d) => String((d.charCodeAt(0) & 0xf) % 10))
    .toLowerCase()
    .trim();
}

/** True when every whitespace-separated token of `query` occurs in `text` (both normalised). */
export function matchesQuery(text: string, query: string): boolean {
  const hay = normalizeArabic(text);
  return normalizeArabic(query)
    .split(/\s+/)
    .filter(Boolean)
    .every((token) => hay.includes(token));
}
