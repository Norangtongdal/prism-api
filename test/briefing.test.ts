import { describe, expect, it } from "vitest";
import { parseCachedBriefing, validateBriefingDraft } from "../src/core/briefing";

const valid = {
  summary: "중립 요약입니다.",
  body: ["지자체는 주말 통행 제한을 검토하고 있습니다."],
  unconfirmed: ["시행 구간은 아직 확정되지 않았습니다."],
  perspectives: [{ name: "대중교통 이용자", keyword: "이동 편의", claim: "대체 교통을 보강해야 합니다.", evidence: "배차 현황을 함께 봐야 합니다.", alternative: null, source_ref: 10 }],
  concerns: ["상권 영향", "도로 혼잡"],
  related_refs: [11],
};

describe("structured Briefing validation", () => {
  it("accepts source-referenced sections and selected related IDs", () => {
    expect(validateBriefingDraft(valid, [10], [11])).toMatchObject({ summary: valid.summary, perspectives: valid.perspectives, concerns: valid.concerns, related_refs: [11] });
  });

  it("requires concerns to be short, bounded, and present in the draft", () => {
    expect(validateBriefingDraft({ ...valid, concerns: [] }, [10], [11])).toMatchObject({ concerns: [] });
    expect(validateBriefingDraft({ ...valid, concerns: ["x".repeat(33)] }, [10], [11])).toBeNull();
    expect(validateBriefingDraft({ ...valid, concerns: ["a", "b", "c", "d", "e"] }, [10], [11])).toBeNull();
    const { concerns: _omitted, ...withoutConcerns } = valid;
    expect(validateBriefingDraft(withoutConcerns, [10], [11])).toBeNull();
  });

  it("rejects unsupported source references, invented related IDs, and oversized paragraphs", () => {
    expect(validateBriefingDraft({ ...valid, perspectives: [{ ...valid.perspectives[0], source_ref: 99 }] }, [10], [11])).toBeNull();
    expect(validateBriefingDraft({ ...valid, related_refs: [999] }, [10], [11])).toBeNull();
    expect(validateBriefingDraft({ ...valid, body: ["One sentence. Another sentence. Third sentence."] }, [10], [11])).toBeNull();
  });

  it("rejects malformed or stale persisted Briefing cache before serving it", () => {
    const cached = { body: valid.body, unconfirmed: valid.unconfirmed,
      perspectives: [{ ...valid.perspectives[0], source_ref: 10 }],
      related: [{ id: 11, url: "https://example.com/related", title: "관련 기사", provider: "test", category: "사회", published_at: "today", summary: null, ai_generated: false, summary_model: null }] };
    expect(parseCachedBriefing(JSON.stringify(cached), [10], [11])).not.toBeNull();
    expect(parseCachedBriefing(JSON.stringify(cached), [11], [10])).toBeNull();
    expect(parseCachedBriefing(JSON.stringify(cached), [10], [12])).toBeNull();
    expect(parseCachedBriefing(JSON.stringify({ ...cached, unexpected: true }), [10], [11])).toBeNull();
    expect(parseCachedBriefing(JSON.stringify({ ...cached, body: ["x".repeat(601) + "."] }), [10], [11])).toBeNull();
  });

  it("reads legacy cached Briefings without concerns as empty concerns, and validates concerns when present", () => {
    const legacy = { body: valid.body, unconfirmed: valid.unconfirmed, perspectives: valid.perspectives, related: [] };
    expect(parseCachedBriefing(JSON.stringify(legacy), [10], [11])).toMatchObject({ concerns: [] });
    expect(parseCachedBriefing(JSON.stringify({ ...legacy, concerns: ["상권 영향"] }), [10], [11])).toMatchObject({ concerns: ["상권 영향"] });
    expect(parseCachedBriefing(JSON.stringify({ ...legacy, concerns: "상권 영향" }), [10], [11])).toBeNull();
  });
});
