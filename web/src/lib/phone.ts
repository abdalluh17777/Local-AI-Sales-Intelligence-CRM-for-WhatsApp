// Phone numbers inside RTL text (DESIGN.md 1): every phone / E.164 / WhatsApp JID renders in `<bdi dir="ltr">` so
// "+966 50…" never reorders around Arabic words. Matches:
//   +966500000001, 966500000001, 0500000001, 500000001, 920012345, 0112345678, 966500000001@s.whatsapp.net
// (dates and times such as 2026-10-03 or 14:30 are left alone).
const PHONE_RE = /(\+?\d{6,15}@[a-z.]+|\+\d[\d\s-]{6,17}\d|\b(?:966|0)?5\d{8}\b|\b920\d{6}\b|\b01\d{8}\b)/g;
const PHONE_ONLY = /^(\+?\d[\d\s-]{5,17}\d|\+?\d{6,15}@[a-z.]+)$/;

/** True when the whole string is a phone number or a JID (a title that needs an LTR island). */
export function isPhoneLike(text: string | null | undefined): boolean {
  return Boolean(text && PHONE_ONLY.test(text.trim()));
}

/** Splits text into [text, phone, text, phone, …]: odd indices are phone numbers. */
export function splitPhones(text: string): string[] {
  return text.split(PHONE_RE);
}
