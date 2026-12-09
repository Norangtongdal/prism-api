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

// ── Demo thought record (2026-12-10 alignment) ──────────────────────
// The demo stores what the sheet collected: the mode the user chose, the raw
// step answers, and the draft snapshots. The shape is bounded even though it
// is private; the app reads it back to redraw the trail.
const DEMO_KEYS = "s1Clue,s1Key,s1Text,s2Clue,s2Index,s2Text,s3Clue,s3Keywords,s3Text,s3Unknown";
const DEMO_MODES = ["comment_draft", "private", "skipped"] as const;
export type DemoThoughtMode = typeof DEMO_MODES[number];
export type DemoThoughtInput = {
  mode: DemoThoughtMode;
  answers: Record<string, unknown> | null;
  draft_initial: string | null;
  draft_final: string | null;
  draft_source: "ai" | "template" | null;
  draft_form: number | null;
};

const optionalIndex = (value: unknown, max: number): boolean =>
  value === null || (Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= max);
const optionalText = (value: unknown, max: number): boolean =>
  value === null || (typeof value === "string" && Array.from(value).length <= max);

function demoAnswers(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const answers = value as Record<string, unknown>;
  if (Object.keys(answers).sort().join(",") !== DEMO_KEYS) return null;
  if (!(answers.s1Key === null || (typeof answers.s1Key === "string" && Array.from(answers.s1Key).length <= 32))) return null;
  if (!optionalIndex(answers.s1Clue, 2) || !optionalIndex(answers.s2Clue, 2) || !optionalIndex(answers.s3Clue, 2)) return null;
  if (!optionalIndex(answers.s2Index, 8)) return null;
  if (!optionalText(answers.s1Text, 1000) || !optionalText(answers.s2Text, 1000) || !optionalText(answers.s3Text, 1000)) return null;
  if (typeof answers.s3Unknown !== "boolean") return null;
  if (!Array.isArray(answers.s3Keywords) || answers.s3Keywords.length > 6
    || !answers.s3Keywords.every(item => typeof item === "string" && Array.from(item).length <= 64)) return null;
  return answers;
}

export function validateDemoThoughtInput(value: Record<string, unknown>): DemoThoughtInput | null {
  const mode = value.mode;
  if (typeof mode !== "string" || !(DEMO_MODES as readonly string[]).includes(mode)) return null;
  if (mode === "skipped") {
    if (Object.keys(value).sort().join(",") !== "issue_id,mode") return null;
    return { mode: mode as DemoThoughtMode, answers: null, draft_initial: null, draft_final: null, draft_source: null, draft_form: null };
  }
  if (Object.keys(value).sort().join(",") !== "answers,draft_final,draft_form,draft_initial,draft_source,issue_id,mode") return null;
  const answers = demoAnswers(value.answers);
  if (!answers) return null;
  if (!optionalText(value.draft_initial, 1000) || !optionalText(value.draft_final, 1000)) return null;
  const draftSource = value.draft_source;
  if (draftSource !== null && draftSource !== "ai" && draftSource !== "template") return null;
  const draftForm = value.draft_form;
  if (draftForm !== null && !(Number.isSafeInteger(draftForm) && Number(draftForm) >= 1 && Number(draftForm) <= 5)) return null;
  return {
    mode: mode as DemoThoughtMode,
    answers,
    draft_initial: typeof value.draft_initial === "string" ? value.draft_initial : null,
    draft_final: typeof value.draft_final === "string" ? value.draft_final : null,
    draft_source: draftSource as "ai" | "template" | null,
    draft_form: draftForm as number | null,
  };
}
