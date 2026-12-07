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
/** Shortest wait between a successful analysis and the next regeneration
 *  (DEC-261207-opinion-map-regen). */
export const MIN_REGENERATION_INTERVAL_SECONDS = 60;

/** A cached map is regenerated only when a public comment was added or edited
 *  since the stored analysis, at least a minute after it. `previousIds` is the
 *  id set stored with that analysis, or null when the stored result cannot be
 *  read (treated as changed). `comments` is the viewer-independent analysis
 *  input, so a change that lands after the input snapshot — while the analysis
 *  is in flight or in the same second as its timestamp — is still seen on the
 *  next eligible read instead of being lost. */
export function shouldRegenerate(
  previousIds: ReadonlySet<number> | null,
  comments: ReadonlyArray<{ id: number; edited_at: number | null }>,
  analyzedAt: number,
  now: number,
): boolean {
  if (now - analyzedAt < MIN_REGENERATION_INTERVAL_SECONDS) return false;
  if (previousIds === null) return true;
  return comments.some(comment => !previousIds.has(comment.id) || (comment.edited_at !== null && comment.edited_at >= analyzedAt));
}

function shortName(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const name = value.trim();
  const size = Array.from(name).length;
  return size >= 2 && size <= 7 && /^[가-힣0-9·\s]+$/u.test(name);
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
  if (raw.groups.length < 2 || raw.groups.length > 6) return null;
  const allowed = new Set(commentIds);
  const seen = new Set<number>();
  const groups: OpinionMapDraftGroup[] = [];
  for (const candidate of raw.groups) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return null;
    const group = candidate as Record<string, unknown>;
    if (Object.keys(group).sort().join(",") !== "comment_ids,core_claim,name,reasons") return null;
    if (!shortName(group.name) || !text(group.core_claim, 160) || !Array.isArray(group.reasons) || group.reasons.length < 1 || group.reasons.length > 4) return null;
    if (!group.reasons.every(reason => text(reason, 120)) || !Array.isArray(group.comment_ids) || group.comment_ids.length < 1) return null;
    const ids = group.comment_ids as unknown[];
    if (new Set(ids).size !== ids.length || !ids.every(id => Number.isSafeInteger(id) && allowed.has(id as number) && !seen.has(id as number))) return null;
    ids.forEach(id => seen.add(id as number));
    groups.push({ name: (group.name as string).trim(), core_claim: (group.core_claim as string).trim(), reasons: (group.reasons as string[]).map(reason => reason.trim()), comment_ids: ids as number[] });
  }
  if (seen.size !== allowed.size) return null;
  const expectedPairs = new Set<string>();
  for (let a = 0; a < groups.length; a += 1) for (let b = a + 1; b < groups.length; b += 1) expectedPairs.add(pairKey(groups[a].name, groups[b].name));
  const pairs: OpinionMapPair[] = [];
  for (const candidate of raw.intersections) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return null;
    const pair = candidate as Record<string, unknown>;
    if (Object.keys(pair).sort().join(",") !== "common_points,divergence,group_a,group_b") return null;
    if (typeof pair.group_a !== "string" || typeof pair.group_b !== "string" || pair.group_a === pair.group_b) return null;
    const key = pairKey(pair.group_a, pair.group_b);
    if (!expectedPairs.has(key) || pairs.some(item => pairKey(item.group_a, item.group_b) === key)) return null;
    if (!Array.isArray(pair.common_points) || pair.common_points.length > 8 || !pair.common_points.every(point => text(point, 100)) || !text(pair.divergence, 240)) return null;
    pairs.push({ group_a: pair.group_a, group_b: pair.group_b, common_points: (pair.common_points as string[]).map(point => point.trim()), divergence: (pair.divergence as string).trim() });
  }
  if (pairs.length !== expectedPairs.size) return null;
  if (new Set(groups.map(group => group.name)).size !== groups.length) return null;
  const validGroups = groups.filter(group => group.name !== "기타" && group.comment_ids.length >= MIN_GROUP_COMMENTS);
  if (validGroups.length < 2) return null;
  const groupedIds = new Set(validGroups.flatMap(group => group.comment_ids));
  const leftovers = commentIds.filter(id => !groupedIds.has(id));
  const remainderGroup = groups.find(group => group.name === "기타");
  if (leftovers.length > 0) {
    if (!remainderGroup) return null;
    remainderGroup.comment_ids = leftovers;
  }
  let other = groups.find(group => group.name === "기타");
  if (other && other.comment_ids.length < MIN_GROUP_COMMENTS) {
    return null;
  }
  const normalized = [...validGroups, ...(other && other.comment_ids.length > 0 ? [other] : [])];
  if (normalized.length > 6) return null;
  const normalizedPairs = pairs.filter(pair => normalized.some(group => group.name === pair.group_a) && normalized.some(group => group.name === pair.group_b));
  const finalGroups = normalized.map((group, index) => ({ ...group, id: `g${index + 1}` } as OpinionMapGroup));
  return { groups: finalGroups, intersections: normalizedPairs, common_ground: supportedCommonGround(raw.common_ground, finalGroups) };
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
    if (!text(item.point, 100) || !Array.isArray(item.comment_ids)) continue;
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
