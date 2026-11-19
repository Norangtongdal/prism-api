export type ThoughtAnswer = { kind: "choice" | "custom"; value: string };
export type ThoughtInput = { issue_id: number; q1: ThoughtAnswer | null; q2_text: string; q3: ThoughtAnswer };

const MAX_CUSTOM_CHARS = 120;
const MAX_REASON_CHARS = 500;

function validText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && Array.from(value).length <= max;
}

function validAnswer(value: unknown, choices: readonly string[]): value is ThoughtAnswer {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const answer = value as Record<string, unknown>;
  if (Object.keys(answer).sort().join(",") !== "kind,value") return false;
  if (answer.kind === "custom") return validText(answer.value, MAX_CUSTOM_CHARS);
  return answer.kind === "choice" && typeof answer.value === "string" && choices.includes(answer.value);
}

// `keptQ3` is the choice already stored on the thought being updated (null on create). It stays
// accepted so an existing saved answer can be re-saved even after the issue's concerns change.
export function validateThoughtInput(value: unknown, issueId: number, keywords: string[], concerns: string[], keptQ3: string | null): ThoughtInput | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (Object.keys(raw).sort().join(",") !== "issue_id,q1,q2_text,q3" || raw.issue_id !== issueId) return null;
  if (typeof raw.q2_text !== "string" || Array.from(raw.q2_text).length > MAX_REASON_CHARS) return null;
  const q1Choices = [...new Set([...keywords, "아직 모르겠어요"] )];
  if (raw.q1 !== null && !validAnswer(raw.q1, q1Choices)) return null;
  const q3Choices = [...new Set([...concerns, "아직 모르겠어요", ...(keptQ3 === null ? [] : [keptQ3])])];
  if (!validAnswer(raw.q3, q3Choices)) return null;
  const q1 = raw.q1 as ThoughtAnswer | null;
  const q3 = raw.q3 as ThoughtAnswer;
  return {
    issue_id: issueId,
    q1: q1 ? { kind: q1.kind, value: q1.value.trim() } : null,
    q2_text: raw.q2_text.trim(),
    q3: { kind: q3.kind, value: q3.value.trim() },
  };
}

export function issueIsNew(updatedAt: number, savedAt: number | null, lastViewedAt: number | null): boolean {
  return updatedAt > Math.max(savedAt ?? 0, lastViewedAt ?? 0);
}

export function isStructuredThought(value: Record<string, unknown> | null): value is Record<string, unknown> & { issue_id: number; q1: unknown; q2_text: unknown; q3: unknown } {
  return value !== null && Object.hasOwn(value, "issue_id") && Object.hasOwn(value, "q2_text") && Object.hasOwn(value, "q3");
}
