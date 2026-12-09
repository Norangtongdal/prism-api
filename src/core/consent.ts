// Server-side consent record (demo consent 2026-12-10-v1). The app shows the
// same four required items; the server stores the accepted set and version so
// the operator can prove what a participant agreed to.
export const CONSENT_VERSION = "2026-12-10-v1";
export const CONSENT_ITEMS = ["terms", "privacy", "age14", "comments"] as const;
export type ConsentId = typeof CONSENT_ITEMS[number];
export type Consents = Record<ConsentId, boolean>;

export function validateConsents(value: unknown): Consents | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some(key => !(CONSENT_ITEMS as readonly string[]).includes(key))) return null;
  if (Object.values(record).some(item => typeof item !== "boolean")) return null;
  if (!CONSENT_ITEMS.every(id => record[id] === true)) return null;
  return Object.fromEntries(CONSENT_ITEMS.map(id => [id, true])) as Consents;
}
