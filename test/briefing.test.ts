import { describe, expect, it } from "vitest";
import { IMPACT_UNKNOWN, parseCachedBriefing, validateBriefingDraft } from "../src/core/briefing";
import manifest from "../scripts/briefing-patches/2026-11-26.manifest.json";

const valid = {
  summary: "중립 요약입니다.",
  body: ["지자체는 주말 통행 제한을 검토하고 있습니다."],
  unconfirmed: ["시행 구간은 아직 확정되지 않았습니다."],
  perspectives: [{ name: "대중교통 이용자", keyword: "이동 편의", claim: "대체 교통을 보강해야 합니다.", evidence: "배차 현황을 함께 봐야 합니다.", alternative: null, source_ref: 10 }],
  concerns: ["상권 영향", "도로 혼잡"],
  related_refs: [11],
  question: "통행 제한은 누구에게 영향을 줄까요?",
  thought_start: { question: "이 이슈에서 가장 신경 쓰이는 점은 무엇인가요?", issues: ["근로시간", "임금 변화", "돌봄 부담", "업무 방식"] },
  facts: [
    "지자체가 주말 도심 차량 통행 제한을 검토한다고 밝혔고, 인근 지자체에서도 비슷한 논의가 이어지고 있어요.",
    "지자체는 적용 구간을 다시 확인하고, 주민 의견을 받은 뒤 결정하기로 했어요.",
  ],
  impacts: [
    { situation: "직장인", change: "주말 이동 경로가 바뀔 수 있어요.", worry: "대체 교통비가 늘 수 있어요.", unknown: "적용 시간대는 아직 정해지지 않았어요." },
    { situation: "대중교통 이용자", change: "버스와 지하철이 덜 붐빌 수 있어요.", worry: "배차가 조정되면 기다리는 시간이 길어질 수 있어요.", unknown: "노선 조정 여부는 아직 정해지지 않았어요." },
    { situation: "주말 상인", change: "손님이 오는 방식이 달라질 수 있어요.", worry: "주말 매출이 줄 수 있어요.", unknown: "지원 방안은 아직 발표되지 않았어요." },
  ],
  applies_to: "대한민국의 20대라면 이동 수단에 따라 영향을 받을 수 있어요. 구체적인 적용 범위는 아직 확인되지 않았어요.",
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

  it("requires today's question to end in the tentative '-ㄹ까요?' form", () => {
    expect(validateBriefingDraft(valid, [10], [11])).not.toBeNull();
    expect(validateBriefingDraft({ ...valid, question: "지금은 어떤 관리와 평가 방식이 필요해요?" }, [10], [11])).toBeNull();
    expect(validateBriefingDraft({ ...valid, question: "앞으로 어떤 관리와 평가 방식이 필요할까?" }, [10], [11])).toBeNull();
    expect(validateBriefingDraft({ ...valid, question: "어떤 점을 살펴볼까요? 그리고 무엇을 더 볼까요?" }, [10], [11])).toBeNull();
    expect(validateBriefingDraft({ ...valid, question: "어떤 관리와 평가 방식이 필요할까요?" }, [10], [11])).not.toBeNull();
    expect(validateBriefingDraft({ ...valid, question: "누구에게 어떤 영향이 있을까요?" }, [10], [11])).not.toBeNull();
  });

  it("requires two narrative paragraphs: what happened and how far it spread, then the response under way", () => {
    expect(validateBriefingDraft(valid, [10], [11])).not.toBeNull();
    // Two sentences per paragraph are allowed; a third is rejected.
    expect(validateBriefingDraft({ ...valid, facts: ["첫 문장이에요. 둘째 문장이에요. 셋째 문장이에요.", valid.facts[1]] }, [10], [11])).toBeNull();
    expect(validateBriefingDraft({ ...valid, facts: [valid.facts[0]] }, [10], [11])).toBeNull();
    expect(validateBriefingDraft({ ...valid, facts: [valid.facts[0], "확인되지 않은 마지막 문장입니다."] }, [10], [11])).toBeNull();
    expect(validateBriefingDraft({ ...valid, facts: [valid.facts[0], "x".repeat(301) + "요."] }, [10], [11])).toBeNull();
    expect(validateBriefingDraft({ ...valid, facts: ["1.2조 원이 투입돼요. 내년부터 시행돼요.", valid.facts[1]] }, [10], [11])).not.toBeNull();
  });

  it("requires impact chips to be short noun-phrase labels, never sentences or clauses", () => {
    expect(validateBriefingDraft(valid, [10], [11])).not.toBeNull();
    const chips = (situation: string) => [
      { ...valid.impacts[0], situation },
      { ...valid.impacts[1], situation: "대학생" },
      { ...valid.impacts[2], situation: "이미 합격한 사람" },
    ];
    // Person-shaped labels the old suffix list wrongly rejected still pass.
    for (const situation of ["수험생", "시험을 앞둔 학생", "어린이", "선수", "농가"]) {
      expect(validateBriefingDraft({ ...valid, impacts: chips(situation) }, [10], [11])).not.toBeNull();
    }
    // Sentence- and clause-shaped labels are rejected by shape alone.
    for (const situation of ["법원의 명령으로 공사가 중단됐어요.", "확진자 증가와 높은 치명률이 대응 부담을 키울 수 있어요", "이번 조치가 양측의 긴장을 키울 수 있다"]) {
      const checks: string[] = [];
      expect(validateBriefingDraft({ ...valid, impacts: chips(situation) }, [10], [11], check => checks.push(check))).toBeNull();
      expect(checks).toContain("impact_label");
    }
    // Shape alone cannot decide whether a noun phrase is a stakeholder: topics
    // like "제안 관세율" pass here and are caught by the prompt and the editorial
    // review of generated briefings instead. That limit is deliberate — a Korean
    // suffix list would reject 어린이·선수·농가 while accepting 투자·병원·항공사.
    expect(validateBriefingDraft({ ...valid, impacts: chips("제안 관세율") }, [10], [11])).not.toBeNull();
    expect(validateBriefingDraft({ ...valid, impacts: chips("25% 인상 가능성") }, [10], [11])).not.toBeNull();
    expect(validateBriefingDraft({ ...valid, impacts: chips("재원 지속 가능성과 기금 운용계획 변경 한도") }, [10], [11])).not.toBeNull();
  });

  it("requires one-sentence impact notes in 해요체 and 1-2 applies-to sentences", () => {
    expect(validateBriefingDraft({ ...valid, impacts: [] }, [10], [11])).toMatchObject({ impacts: [] });
    expect(validateBriefingDraft({ ...valid, impacts: [{ ...valid.impacts[0], situation: "직장인" }, ...valid.impacts.slice(0, 2)] }, [10], [11])).toBeNull();
    expect(validateBriefingDraft({ ...valid, impacts: [{ ...valid.impacts[0], worry: "부담이 커질 수 있습니다." }, ...valid.impacts.slice(1)] }, [10], [11])).toBeNull();
    expect(validateBriefingDraft({ ...valid, impacts: [{ ...valid.impacts[0], worry: "부담이 커질 수 있어요. 다음 문장이에요." }, ...valid.impacts.slice(1)] }, [10], [11])).toBeNull();
    expect(validateBriefingDraft({ ...valid, applies_to: "영향을 받을 수 있어요. 범위는 확인이 필요해요. 세 번째 문장이에요." }, [10], [11])).toBeNull();
  });

  it("requires four short issue choices in the precomputed thought-start field", () => {
    expect(validateBriefingDraft(valid, [10], [11])).not.toBeNull();
    expect(validateBriefingDraft({ ...valid, thought_start: { ...valid.thought_start, issues: ["하나", "하나", "셋", "넷"] } }, [10], [11])).toBeNull();
    expect(validateBriefingDraft({ ...valid, thought_start: { ...valid.thought_start, question: "무엇을 생각합니까?" } }, [10], [11])).toBeNull();
    // thought_start keeps its older "요?" rule: only today's question changes.
    expect(validateBriefingDraft({ ...valid, thought_start: { ...valid.thought_start, question: "가장 신경 쓰이는 점은 무엇인가요?" } }, [10], [11])).not.toBeNull();
  });

  it("reports stable validator check names for each newly added section", () => {
    for (const [field, value, expected] of [
      ["question", "설명이에요. 무엇이 달라질까요?", "question"],
      ["facts", ["첫 사실이에요."], "facts"],
      ["impacts", [...valid.impacts, ...valid.impacts], "impacts_count"],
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

  it("omits stale references without discarding independent sections", () => {
    const cached = { body: valid.body, unconfirmed: valid.unconfirmed,
      perspectives: [{ ...valid.perspectives[0], source_ref: 10 }],
      related: [{ id: 11, url: "https://example.com/related", title: "관련 기사", provider: "test", category: "사회", published_at: "today", summary: null, ai_generated: false, summary_model: null }] };
    expect(parseCachedBriefing(JSON.stringify(cached), [10], [11])).not.toBeNull();
    expect(parseCachedBriefing(JSON.stringify(cached), [11], [10])).toMatchObject({ body: cached.body, perspectives: [], related: [] });
    expect(parseCachedBriefing(JSON.stringify(cached), [10], [12])).toMatchObject({ related: [], body: cached.body });
    expect(parseCachedBriefing(JSON.stringify({ ...cached, unexpected: true }), [10], [11])).toBeNull();
    expect(parseCachedBriefing(JSON.stringify({ ...cached, body: ["x".repeat(601) + "."] }), [10], [11])).toMatchObject({ body: [], perspectives: cached.perspectives });
    expect(parseCachedBriefing(JSON.stringify({ related: cached.related, perspectives: [{ source_ref: 404 }] }), [10], [11])).toBeNull();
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
      question: valid.question, facts: valid.facts, impacts: null, impact_evidence: [], applies_to: "개인에게 미칠 구체적인 영향은 아직 확인되지 않았어요.", thought_start: valid.thought_start,
    });
    expect(parseCachedBriefing(JSON.stringify({ ...withScreenFields, facts: ["하나만 있어요."] }), [10], [11])).toMatchObject({facts:["하나만 있어요."], body:valid.body});
    expect(parseCachedBriefing(JSON.stringify({ ...legacy, concerns: ["상권 영향"] }), [10], [11])).toMatchObject({ concerns: ["상권 영향"] });
    expect(parseCachedBriefing(JSON.stringify({ ...legacy, concerns: "상권 영향" }), [10], [11])).toMatchObject({ body: valid.body, concerns: [] });
  });

  it("keeps briefings generated before this contract readable: plain 해요체 question, topic chips, two-sentence paragraphs", () => {
    const older = {
      body: valid.body, unconfirmed: valid.unconfirmed, perspectives: valid.perspectives, concerns: valid.concerns, related: [],
      question: "지금은 어떤 관리와 평가 방식이 필요해요?",
      facts: ["국세청이 발표한 첫 번째 사실이에요.", "공단이 발표한 두 번째 사실이에요."],
      impacts: [
        { situation: "제안 관세율", change: "관세율이 달라질 수 있어요.", worry: "부담이 커질 수 있어요.", unknown: "확정 시점은 아직 몰라요." },
        { situation: "25% 인상 가능성", change: "협상이 이어질 수 있어요.", worry: "수출이 줄 수 있어요.", unknown: "적용 품목은 아직 몰라요." },
        { situation: "AI·반도체주 급락", change: "시장이 흔들릴 수 있어요.", worry: "손실이 생길 수 있어요.", unknown: "회복 시점은 아직 몰라요." },
      ],
      applies_to: valid.applies_to, thought_start: valid.thought_start,
    };
    const source = { id: 10, title: "제안 관세율, 관세율이 달라질 수 있어요." };
    expect(parseCachedBriefing(JSON.stringify(older), [10], [11], undefined, [source])).toMatchObject({ question: older.question, facts: older.facts, impacts: null, impact_evidence: [] });
  });

  it("recognizes the reviewed edition only for the original issue, source set and exact impact rows", () => {
    const target = manifest.targets.find(t => t.issue_id === 8187)!;
    const sources = target.sources.map(s => ({id:s.article_id,title:s.title,provider:s.provider}));
    const cached = {body:valid.body, impacts:target.after.impacts, applies_to:valid.applies_to};
    const project = (raw: unknown, id = target.issue_id, members = sources) =>
      parseCachedBriefing(JSON.stringify(raw), members.map(s => s.id), [], undefined, members, {id,title:target.title});
    const result = project(cached)!;
    expect(result.impacts).toEqual(target.after.impacts);
    expect(result.impact_evidence).toHaveLength(4);
    expect(result.impact_evidence?.every(e => e.kind === "editorial" && e.source_refs.length === sources.length && !e.change_refs.length)).toBe(true);
    expect(result.applies_to).not.toContain("20대");
    expect(project(cached, 8188)?.impacts).toBeNull();
    expect(project(cached, 8187, sources.slice(1))?.impacts).toBeNull();
    expect(project(cached, 8187, sources.map(s => ({...s,title:"다른 제목"})))?.impacts).toBeNull();
    expect(project({...cached,impact_evidence:result.impact_evidence,
      impacts:cached.impacts.map((r,i) => i ? r : {...r,worry:"다른 설명이에요."})}))
      .toMatchObject({body:valid.body,impacts:null,impact_evidence:[]});
  });

  it("uses explicit beneficiary context and complete role-specific public summary statements for an unmarked legacy row", () => {
    const role = "돌봄을 맡은 가족";
    const change = "올해부터 돌봄을 맡은 가족도 온라인으로 신청할 수 있어요.";
    const worry = "접수가 몰리면 돌봄을 맡은 가족의 대기 시간이 길어질 수 있어요.";
    const source = {id:10,title:"시청, 접수 방식 변경",summary:`이번 지원 대상자는 ${role}이에요. ${change} ${worry}`};
    const cache = { body:valid.body, impacts:[{situation:role,change,worry,unknown:"수입이 늘어날 거예요."}] };
    expect(parseCachedBriefing(JSON.stringify(cache),[10],[],undefined,[source])).toMatchObject({
      impacts:[{situation:role,change,worry,unknown:IMPACT_UNKNOWN.unknown}],
      impact_evidence:[{kind:"source_attributed",change_refs:[10],worry_refs:[10],unknown_refs:[]}],
    });
    expect(parseCachedBriefing(JSON.stringify(cache),[10],[],undefined,[{...source,summary:"다른 내용이에요."}]))
      .toMatchObject({body:valid.body,impacts:null});
  });
});
