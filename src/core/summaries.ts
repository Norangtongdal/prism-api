export const SUMMARY_MAX_INPUT_BYTES = 12_000;
export const SUMMARY_MAX_LENGTH = 1_000;

export type SummaryResult = { summary: string; model: string };

export function cleanSummary(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/[\u0000-\u001f\u007f-\u009f]/gu, " ").replace(/\s+/gu, " ").trim();
  return cleaned ? Array.from(cleaned).slice(0, SUMMARY_MAX_LENGTH).join("") : null;
}

export function parseSummaryPayload(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length !== 1 || !("summary" in record)) return null;
  return cleanSummary(record.summary);
}

export function limitUtf8(value: string, maxBytes: number): string {
  const encoder = new TextEncoder();
  let result = "";
  let bytes = 0;
  for (const point of value) {
    const size = encoder.encode(point).length;
    if (bytes + size > maxBytes) break;
    result += point;
    bytes += size;
  }
  return result;
}

export function utcMonth(epochSeconds: number): string {
  return new Date(epochSeconds * 1000).toISOString().slice(0, 7);
}

export function fallbackModels(value: string): string[] {
  const models = value.split(",").map(model => model.trim()).filter(Boolean);
  return [...new Set(models)].slice(0, 3);
}
