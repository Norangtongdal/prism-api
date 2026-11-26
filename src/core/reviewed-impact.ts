// Read-only recognition of the approved public edition, not a repair, an
// alternate source of briefing text, or examples for model generation.
import manifest from "../../scripts/briefing-patches/2026-11-26.manifest.json";
import type { Article, BriefingImpact, ImpactEvidence } from "../types";

export function reviewedImpactEvidence(issue: {id: number; title: string} | undefined,
  sources: (Pick<Article, "id" | "title"> & Partial<Pick<Article, "provider">>)[],
  raw: unknown): ImpactEvidence[] | null {
  if (!issue || !Array.isArray(raw)) return null;
  const target = manifest.targets.find(t => t.issue_id === issue.id && t.title === issue.title);
  if (!target || target.sources.length !== sources.length ||
    !target.sources.every(ref => sources.some(s => s.id === ref.article_id && s.provider === ref.provider && s.title === ref.title))) return null;
  const rows = target.after.impacts;
  if (rows.length !== raw.length || !rows.every((expected, i) => {
    const row = raw[i];
    return row && Object.keys(row).length === 4 && (Object.keys(expected) as (keyof BriefingImpact)[])
      .every(key => expected[key] === row[key]);
  })) return null;
  const source_refs = target.sources.map(ref => ref.article_id);
  // The manifest identifies the reviewed source SET, not individual sentences.
  return rows.map(({ situation }) => ({ situation, kind: "editorial", source_refs,
    change_refs: [], worry_refs: [], unknown_refs: [] }));
}
