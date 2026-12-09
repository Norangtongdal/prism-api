export type OpinionMapDraftGroup = {
  name: string;
  comment_ids: number[];
  core_claim: string;
  reasons: string[];
};

export type OpinionMapPair = {
  group_a: string;
  group_b: string;
  common_points: string[];
  divergence: string;
};

/** A point that comments from at least two groups support, with its evidence
 *  (DEC-261202-common-ground). Never shown without the supporting ids. */
export type OpinionCommonGround = { point: string; comment_ids: number[] };
export type OpinionMapDraft = { groups: OpinionMapDraftGroup[]; intersections: OpinionMapPair[]; common_ground?: OpinionCommonGround[] };
export type OpinionMapGroup = OpinionMapDraftGroup & { id: string };
export type OpinionMapAnalysis = { groups: OpinionMapGroup[]; intersections: OpinionMapPair[]; common_ground: OpinionCommonGround[] };
export const MAX_COMMON_GROUND = 2;
export const MIN_PUBLIC_COMMENTS = 15;
export const MIN_GROUP_COMMENTS = 3;
export const MIN_GROUPS = 3;
export const MAX_GROUPS = 5;
export const MAX_INTERSECTIONS = 3;
// Text limits enforced by validateAndNormalizeDraft and mirrored by the OpenRouter schema.
export const OPINION_MAP_LIMITS = { nameMin: 2, nameMax: 10, coreClaim: 160, reason: 120, commonPoint: 100, divergence: 240 } as const;
/** A regeneration started within this window suppresses duplicate runs. */
export const RUN_LOCK_SECONDS = 120;

/** The demo regenerates only when the visible comment set changes (ids and
 *  edit times, which also move on delete/hide). There is no post-analysis
 *  cooldown; concurrency is bounded by RUN_LOCK_SECONDS instead. */
export function shouldRegenerate(previousSignature: string | null, signature: string): boolean {
  return previousSignature === null || previousSignature !== signature;
}

/** Stable fingerprint of the visible set: id + last edit time, order retained.
 *  A delete, hide, add or edit therefore always changes the signature. */
export async function signatureOf(comments: ReadonlyArray<{ id: number; edited_at: number | null }>): Promise<string> {
  const source = comments.map(comment => `${comment.id}:${comment.edited_at ?? ""}`).join("|");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(source));
  return [...new Uint8Array(digest)].slice(0, 10).map(value => value.toString(16).padStart(2, "0")).join("");
}

function shortName(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const name = value.trim();
  const size = Array.from(name).length;
  return size >= OPINION_MAP_LIMITS.nameMin && size <= OPINION_MAP_LIMITS.nameMax && /^[가-힣0-9·\s]+$/u.test(name);
}

function text(value: unknown, max: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && Array.from(value).length <= max;
}

export function validateAndNormalizeDraft(value: unknown, commentIds: number[]): OpinionMapAnalysis | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const keys = Object.keys(raw).sort().join(",");
  if ((keys !== "groups,intersections" && keys !== "common_ground,groups,intersections") || !Array.isArray(raw.groups) || !Array.isArray(raw.intersections)) return null;
  if (raw.common_ground !== undefined && !Array.isArray(raw.common_ground)) return null;
  if (raw.groups.length < MIN_GROUPS || raw.groups.length > MAX_GROUPS) return null;
  const allowed = new Set(commentIds);
  const seen = new Set<number>();
  const groups: OpinionMapDraftGroup[] = [];
  for (const candidate of raw.groups) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return null;
    const group = candidate as Record<string, unknown>;
    if (Object.keys(group).sort().join(",") !== "comment_ids,core_claim,name,reasons") return null;
    if (!shortName(group.name) || !text(group.core_claim, OPINION_MAP_LIMITS.coreClaim) || !Array.isArray(group.reasons)
      || group.reasons.length < 2 || group.reasons.length > 3) return null;
    if (!group.reasons.every(reason => text(reason, OPINION_MAP_LIMITS.reason)) || !Array.isArray(group.comment_ids) || group.comment_ids.length < 1) return null;
    const ids = group.comment_ids as unknown[];
    if (new Set(ids).size !== ids.length || !ids.every(id => Number.isSafeInteger(id) && allowed.has(id as number) && !seen.has(id as number))) return null;
    ids.forEach(id => seen.add(id as number));
    groups.push({ name: (group.name as string).trim(), core_claim: (group.core_claim as string).trim(), reasons: (group.reasons as string[]).map(reason => reason.trim()), comment_ids: ids as number[] });
  }
  if (new Set(groups.map(group => group.name)).size !== groups.length) return null;
  // Leftovers go to the largest group so the map's shares still cover every
  // visible comment instead of rejecting an otherwise usable analysis.
  const missing = commentIds.filter(id => !seen.has(id));
  if (missing.length) {
    groups.sort((a, b) => b.comment_ids.length - a.comment_ids.length);
    groups[0].comment_ids.push(...missing);
  }
  groups.sort((a, b) => b.comment_ids.length - a.comment_ids.length || a.name.localeCompare(b.name));
  if (groups.some(group => group.comment_ids.length < MIN_GROUP_COMMENTS)) return null;
  const names = new Set(groups.map(group => group.name));
  const pairs: OpinionMapPair[] = [];
  const seenPairs = new Set<string>();
  for (const candidate of raw.intersections) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return null;
    const pair = candidate as Record<string, unknown>;
    if (Object.keys(pair).sort().join(",") !== "common_points,divergence,group_a,group_b") return null;
    if (typeof pair.group_a !== "string" || typeof pair.group_b !== "string" || pair.group_a === pair.group_b) return null;
    if (!names.has(pair.group_a) || !names.has(pair.group_b)) return null;
    const key = pairKey(pair.group_a, pair.group_b);
    if (seenPairs.has(key)) return null;
    seenPairs.add(key);
    if (!Array.isArray(pair.common_points) || pair.common_points.length > 3 || !pair.common_points.every(point => text(point, OPINION_MAP_LIMITS.commonPoint)) || !text(pair.divergence, OPINION_MAP_LIMITS.divergence)) return null;
    pairs.push({ group_a: pair.group_a, group_b: pair.group_b, common_points: (pair.common_points as string[]).map(point => point.trim()), divergence: (pair.divergence as string).trim() });
  }
  if (pairs.length > MAX_INTERSECTIONS) return null;
  const finalGroups = groups.map((group, index) => ({ ...group, id: `g${index + 1}` } as OpinionMapGroup));
  return { groups: finalGroups, intersections: pairs, common_ground: supportedCommonGround(raw.common_ground, finalGroups) };
}

/** Keeps only points whose cited comments exist and span at least two groups;
 *  a point without that evidence is dropped instead of being shown. */
export function supportedCommonGround(value: unknown, groups: Array<{ id: string; comment_ids: number[] }>): OpinionCommonGround[] {
  if (!Array.isArray(value)) return [];
  const groupOf = new Map<number, string>();
  for (const group of groups) for (const id of group.comment_ids) groupOf.set(id, group.id);
  const kept: OpinionCommonGround[] = [];
  for (const candidate of value) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) continue;
    const item = candidate as Record<string, unknown>;
    if (!text(item.point, OPINION_MAP_LIMITS.commonPoint) || !Array.isArray(item.comment_ids)) continue;
    const ids = [...new Set(item.comment_ids.filter((id): id is number => Number.isSafeInteger(id) && groupOf.has(id as number)))];
    if (ids.length < 2 || new Set(ids.map(id => groupOf.get(id))).size < 2) continue;
    kept.push({ point: (item.point as string).trim(), comment_ids: ids });
    if (kept.length === MAX_COMMON_GROUND) break;
  }
  return kept;
}

export function pairKey(a: string, b: string): string {
  return [a, b].sort().join("\u0000");
}

export function interleaveByGroup<T extends { id: number; created_at: number }>(items: T[], groupByComment: Map<number, string>): T[] {
  const buckets = new Map<string, T[]>();
  for (const item of [...items].sort((a, b) => b.created_at - a.created_at)) {
    const key = groupByComment.get(item.id) ?? "__unassigned";
    buckets.set(key, [...(buckets.get(key) ?? []), item]);
  }
  const keys = [...buckets.keys()];
  const result: T[] = [];
  while (keys.some(key => (buckets.get(key)?.length ?? 0) > 0)) {
    for (const key of keys) {
      const next = buckets.get(key)?.shift();
      if (next) result.push(next);
    }
  }
  return result;
}
