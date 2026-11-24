import { describe, expect, it } from "vitest";
import { parseCachedBriefing, validateBriefingDraft } from "../src/core/briefing";

const valid = {
  summary: "중립 요약입니다.",
  body: ["지자체는 주말 통행 제한을 검토하고 있습니다."],
  unconfirmed: ["시행 구간은 아직 확정되지 않았습니다."],
  perspectives: [{ name: "대중교통 이용자", keyword: "이동 편의", claim: "대체 교통을 보강해야 합니다.", evidence: "배차 현황을 함께 봐야 합니다.", alternative: null, source_ref: 10 }],
  concerns: ["상권 영향", "도로 혼잡"],
  related_refs: [11],
  question: "일하는 날을 줄이면 무엇을 얻을 수 있을까요?",
  thought_start: { question: "이 이슈에서 가장 신경 쓰이는 점은 무엇인가요?", issues: ["근로시간", "임금 변화", "돌봄 부담", "업무 방식"] },
  facts: ["정부는 근로시간 조정 방안을 발표했어요.", "공식 통계에서 평균 근로시간이 공개됐어요."],
  impacts: [
    { situation: "직장인", change: "쉬는 날이 늘 수 있어요.", worry: "업무량이 유지되면 부담이 커질 수 있어요.", unknown: "적용 일정은 아직 정해지지 않았어요." },
    { situation: "아르바이트생", change: "근무 일정이 달라질 수 있어요.", worry: "근무 시간이 줄면 수입이 줄 수 있어요.", unknown: "단시간 근로자 적용 여부는 아직 정해지지 않았어요." },
    { situation: "자영업자", change: "운영 시간이 바뀔 수 있어요.", worry: "인력 배치에 부담이 생길 수 있어요.", unknown: "업종별 지원 여부는 아직 정해지지 않았어요." },
  ],
  applies_to: "대한민국의 20대라면 근로 형태에 따라 영향을 받을 수 있어요. 구체적인 적용 범위는 아직 확인되지 않았어요.",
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

  it("requires a 해요체 question, exactly two one-sentence facts, 3-4 distinct impact cards, and 1-2 applies-to sentences", () => {
    expect(validateBriefingDraft(valid, [10], [11])).not.toBeNull();
    expect(validateBriefingDraft({ ...valid, question: "무엇이 달라질까요? 그리고 누구에게 적용될까요?" }, [10], [11])).toBeNull();
    expect(validateBriefingDraft({ ...valid, facts: [valid.facts[0]] }, [10], [11])).toBeNull();
    expect(validateBriefingDraft({ ...valid, facts: ["확인된 사실이에요. 추가 사실이에요.", valid.facts[1]] }, [10], [11])).toBeNull();
    expect(validateBriefingDraft({ ...valid, facts: ["실업률은 3.5%로 집계됐어요.", valid.facts[1]] }, [10], [11])).not.toBeNull();
    expect(validateBriefingDraft({ ...valid, facts: ["1.2조 원이 투입돼요. 내년부터 시행돼요.", valid.facts[1]] }, [10], [11])).toBeNull();
    expect(validateBriefingDraft({ ...valid, body: ["미국(U.S.) 실업률은 3.5%예요."] }, [10], [11])).not.toBeNull();
    expect(validateBriefingDraft({ ...valid, impacts: valid.impacts.slice(0, 2) }, [10], [11])).toBeNull();
    expect(validateBriefingDraft({ ...valid, impacts: [{ ...valid.impacts[0], situation: "직장인" }, ...valid.impacts.slice(0, 2)] }, [10], [11])).toBeNull();
    expect(validateBriefingDraft({ ...valid, impacts: [{ ...valid.impacts[0], worry: "부담이 커질 수 있습니다." }, ...valid.impacts.slice(1)] }, [10], [11])).toBeNull();
    expect(validateBriefingDraft({ ...valid, applies_to: "영향을 받을 수 있어요. 범위는 확인이 필요해요. 세 번째 문장이에요." }, [10], [11])).toBeNull();
  });

  it("requires four short issue choices in the precomputed thought-start field", () => {
    expect(validateBriefingDraft(valid, [10], [11])).not.toBeNull();
    expect(validateBriefingDraft({ ...valid, thought_start: { ...valid.thought_start, issues: ["하나", "하나", "셋", "넷"] } }, [10], [11])).toBeNull();
    expect(validateBriefingDraft({ ...valid, thought_start: { ...valid.thought_start, question: "무엇을 생각합니까?" } }, [10], [11])).toBeNull();
  });

  it("reports stable validator check names for each newly added section", () => {
    for (const [field, value, expected] of [
      ["question", "설명이에요. 무엇이 달라질까요?", "question"],
      ["facts", ["첫 사실이에요."], "facts"],
      ["impacts", valid.impacts.slice(0, 2), "impacts_count"],
      ["applies_to", "아직 확인되지 않았습니다.", "applies_to"],
    ] as const) {
      const checks: string[] = [];
      validateBriefingDraft({ ...valid, [field]: value }, [10], [11], check => checks.push(check));
      expect(checks).toContain(expected);
    }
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
    expect(parseCachedBriefing(JSON.stringify(legacy), [10], [11])).toMatchObject({
      concerns: [], question: null, facts: null, impacts: null, applies_to: null, thought_start: null,
    });
    const withScreenFields = {
      body: valid.body, unconfirmed: valid.unconfirmed, perspectives: valid.perspectives, concerns: valid.concerns, related: [],
      question: valid.question, facts: valid.facts, impacts: valid.impacts, applies_to: valid.applies_to, thought_start: valid.thought_start,
    };
    expect(parseCachedBriefing(JSON.stringify(withScreenFields), [10], [11])).toMatchObject({
      question: valid.question, facts: valid.facts, impacts: valid.impacts, applies_to: valid.applies_to, thought_start: valid.thought_start,
    });
    expect(parseCachedBriefing(JSON.stringify({ ...withScreenFields, facts: ["하나만 있어요."] }), [10], [11])).toBeNull();
    expect(parseCachedBriefing(JSON.stringify({ ...legacy, concerns: ["상권 영향"] }), [10], [11])).toMatchObject({ concerns: ["상권 영향"] });
    expect(parseCachedBriefing(JSON.stringify({ ...legacy, concerns: "상권 영향" }), [10], [11])).toBeNull();
  });
});
