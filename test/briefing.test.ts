import { describe, expect, it } from "vitest";
import { parseCachedBriefing, validateBriefingDraft } from "../src/core/briefing";

const valid = {
  summary: "중립 요약입니다.",
  body: ["지자체는 주말 통행 제한을 검토하고 있습니다."],
  unconfirmed: ["시행 구간은 아직 확정되지 않았습니다."],
  perspectives: [{ name: "대중교통 이용자", keyword: "이동 편의", claim: "대체 교통을 보강해야 합니다.", evidence: "배차 현황을 함께 봐야 합니다.", alternative: null, source_ref: 10 }],
  concerns: ["상권 영향", "도로 혼잡"],
  related_refs: [11],
  fact_titles: ["통행 제한 논의", "인근 지자체", "주민 의견 수렴"], related_reasons: ["주말 이동 변화"],
  question: "통행 제한은 누구에게 영향을 줄까요?",
  thought_start: { question: "이 이슈에서 가장 신경 쓰이는 점은 무엇인가요?", issues: ["근로시간", "임금 변화", "돌봄 부담", "업무 방식"] },
  facts: [
    "지자체가 주말 도심 차량 통행 제한을 검토한다고 밝혔어요.",
    "인근 지자체에서도 비슷한 논의가 이어지고 있어요.",
    "지자체는 적용 구간을 다시 확인하고, 주민 의견을 받은 뒤 결정하기로 했어요.",
  ],
  impacts: [
    { situation: "직장인", change: "주말 이동 경로가 바뀔 수 있어요.", worry: "대체 교통비가 늘 수 있어요.", unknown: "적용 시간대는 아직 정해지지 않았어요." },
    { situation: "대중교통 이용자", change: "버스와 지하철이 덜 붐빌 수 있어요.", worry: "배차가 조정되면 기다리는 시간이 길어질 수 있어요.", unknown: "노선 조정 여부는 아직 정해지지 않았어요." },
    { situation: "주말 상인", change: "손님이 오는 방식이 달라질 수 있어요.", worry: "주말 매출이 줄 수 있어요.", unknown: "지원 방안은 아직 발표되지 않았어요." },
  ],
};

describe("structured Briefing validation", () => {
  it("accepts source-referenced sections and selected related IDs", () => {
    expect(validateBriefingDraft(valid, [10], [11])).toMatchObject({ summary: valid.summary, perspectives: valid.perspectives, concerns: valid.concerns, related_refs: [11] });
  });

  it("keeps fact titles in order and associates reasons with the selected article IDs", () => {
    const fact_titles = ["통행 제한 논의", "인근 지자체", "주민 의견 수렴"];
    const draft = validateBriefingDraft({ ...valid, fact_titles, related_reasons: ["주말 이동 변화"] }, [10], [11]);
    expect(draft?.related_reasons).toEqual([{ id: 11, reason: "주말 이동 변화" }]);
    const article = { id: 11, title: "교통", provider: "지역지", category: "사회", url: "https://example.org/news", published_at: "2026-12-06", summary: null, ai_generated: false, summary_model: null };
    expect(parseCachedBriefing(JSON.stringify({ ...draft, related: [article] }), [10], [11])).toMatchObject({ fact_titles, related_reasons: draft?.related_reasons });
  });

  it("drops only the invalid enrichment without rejecting a valid briefing", () => {
    const noReasons = validateBriefingDraft({ ...valid, related_reasons: [] }, [10], [11]);
    expect(noReasons).toMatchObject({ related_refs: [11], fact_titles: valid.fact_titles });
    expect(noReasons).not.toHaveProperty("related_reasons");
    const noTitles = validateBriefingDraft({ ...valid, fact_titles: ["제목", " "] }, [10], [11]);
    expect(noTitles).toMatchObject({ facts: valid.facts, related_reasons: [{ id: 11, reason: valid.related_reasons[0] }] });
    expect(noTitles).not.toHaveProperty("fact_titles");
    const { fact_titles, related_reasons, ...legacy } = valid;
    const draft = validateBriefingDraft(legacy, [10], [11]);
    expect(draft).toMatchObject(legacy);
    expect(draft).not.toHaveProperty("fact_titles");
    expect(draft).not.toHaveProperty("related_reasons");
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

  it("requires three items: event, spread, response", () => {
    expect(validateBriefingDraft(valid, [10], [11])).not.toBeNull();
    expect(validateBriefingDraft({ ...valid, facts: valid.facts.slice(0, 2) }, [10], [11])).toBeNull();
    // Two sentences per paragraph are allowed; a third is rejected.
    expect(validateBriefingDraft({ ...valid, facts: ["첫 문장이에요. 둘째 문장이에요. 셋째 문장이에요.", valid.facts[1], valid.facts[2]] }, [10], [11])).toBeNull();
    expect(validateBriefingDraft({ ...valid, facts: [valid.facts[0]] }, [10], [11])).toBeNull();
    expect(validateBriefingDraft({ ...valid, facts: [valid.facts[0], valid.facts[1], "확인되지 않은 마지막 문장입니다."] }, [10], [11])).toBeNull();
    expect(validateBriefingDraft({ ...valid, facts: [valid.facts[0], valid.facts[1], "x".repeat(301) + "요."] }, [10], [11])).toBeNull();
    expect(validateBriefingDraft({ ...valid, facts: ["1.2조 원이 투입돼요. 내년부터 시행돼요.", valid.facts[1], valid.facts[2]] }, [10], [11])).not.toBeNull();
  });

  it("reads both stored counts and omits mismatched headings without dropping facts", () => {
    for (const count of [2, 3]) {
      const facts = valid.facts.slice(0, count);
      const fact_titles = valid.fact_titles.slice(0, count);
      const read = (headings: string[]) => parseCachedBriefing(JSON.stringify({ facts, fact_titles: headings }), [], []);
      expect(read(fact_titles)).toMatchObject({ facts, fact_titles });
      const mismatch = read(valid.fact_titles.slice(0, count === 2 ? 3 : 2));
      expect(mismatch?.facts).toEqual(facts);
      expect(mismatch).not.toHaveProperty("fact_titles");
    }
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

  it("requires one-sentence impact notes in 해요체", () => {
    expect(validateBriefingDraft({ ...valid, impacts: valid.impacts.slice(0, 2) }, [10], [11])).toBeNull();
    expect(validateBriefingDraft({ ...valid, impacts: [{ ...valid.impacts[0], situation: "직장인" }, ...valid.impacts.slice(0, 2)] }, [10], [11])).toBeNull();
    expect(validateBriefingDraft({ ...valid, impacts: [{ ...valid.impacts[0], worry: "부담이 커질 수 있습니다." }, ...valid.impacts.slice(1)] }, [10], [11])).toBeNull();
    expect(validateBriefingDraft({ ...valid, impacts: [{ ...valid.impacts[0], worry: "부담이 커질 수 있어요. 다음 문장이에요." }, ...valid.impacts.slice(1)] }, [10], [11])).toBeNull();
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
      ["impacts", valid.impacts.slice(0, 2), "impacts_count"],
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

  it("projects only recognized public fields and preserves independent cached sections", () => {
    const cached = { body: valid.body, unconfirmed: valid.unconfirmed,
      perspectives: [{ ...valid.perspectives[0], source_ref: 10 }],
      related: [{ id: 11, url: "https://example.com/related", title: "관련 기사", provider: "test", category: "사회", published_at: "today", summary: null, ai_generated: false, summary_model: null }] };
    expect(parseCachedBriefing(JSON.stringify(cached), [10], [11])?.related).toEqual(cached.related);
    expect(parseCachedBriefing(JSON.stringify(cached), [11], [10])).toMatchObject({body:valid.body, perspectives:[],related:[]});
    const mixed = parseCachedBriefing(JSON.stringify({ ...cached, impacts:valid.impacts, impact_evidence:"invalid",
      applies_to:"레거시 캐시 필드예요.", input_source_ids:[10,99], unexpected:"private" }), [10], [12]);
    expect(mixed).toMatchObject({impacts:valid.impacts, input_source_ids:[10], related:[]});
    expect(mixed).not.toHaveProperty("applies_to");
    expect(JSON.stringify(mixed)).not.toMatch(/private|impact_evidence/);
    expect(parseCachedBriefing(JSON.stringify({ ...cached, body: ["x".repeat(601) + "."] }), [10], [11])).toMatchObject({body:[], perspectives:cached.perspectives});
    expect(parseCachedBriefing('{"input_source_ids":[10],"impact_evidence":[]}', [10], [])).toBeNull();
  });

  it("keeps shipped markers additive without suppressing stored text if an anchor expires", () => {
    const impact = valid.impacts[0];
    const member = {id:10, title:impact.situation, summary:impact.change, provider:"test", category:"사회",
      url:"https://example.org/10", published_at:"today", ai_generated:true, summary_model:"test"};
    const marker = {situation:impact.situation, kind:"source_attributed", source_refs:[10], change_refs:[10],
      worry_refs:[], unknown_refs:[], anchors:{role:member.title, change:member.summary}};
    const cache = JSON.stringify({impacts:[impact], impact_evidence:[marker], applies_to:"레거시 캐시 필드예요."});
    const read = (title: string) => parseCachedBriefing(cache, [10], [], [{...member, title}]);
    expect(read(member.title)).toMatchObject({impacts:[impact], impact_evidence:[{change_refs:[10]}]});
    expect(read(member.title)).not.toHaveProperty("applies_to");
    expect(read("changed title")).toMatchObject({impacts:[impact]});
    expect(read("changed title")?.impact_evidence).toBeUndefined();
  });

  it("reads legacy cached Briefings without concerns as empty concerns, and validates concerns when present", () => {
    const legacy = { body: valid.body, unconfirmed: valid.unconfirmed, perspectives: valid.perspectives, related: [] };
    expect(parseCachedBriefing(JSON.stringify(legacy), [10], [11])).toMatchObject({
      concerns: [], question: null, facts: null, impacts: null, thought_start: null,
    });
    const withScreenFields = {
      body: valid.body, unconfirmed: valid.unconfirmed, perspectives: valid.perspectives, concerns: valid.concerns, related: [],
      question: valid.question, facts: valid.facts, impacts: valid.impacts, thought_start: valid.thought_start,
    };
    expect(parseCachedBriefing(JSON.stringify(withScreenFields), [10], [11])).toMatchObject({
      question: valid.question, facts: valid.facts, impacts: valid.impacts, thought_start: valid.thought_start,
    });
    expect(parseCachedBriefing(JSON.stringify({ ...withScreenFields, facts: ["하나만 있어요."] }), [10], [11])).toMatchObject({facts:["하나만 있어요."]});
    expect(parseCachedBriefing(JSON.stringify({ ...legacy, concerns: ["상권 영향"] }), [10], [11])).toMatchObject({ concerns: ["상권 영향"] });
    expect(parseCachedBriefing(JSON.stringify({ ...legacy, concerns: "상권 영향" }), [10], [11])).toMatchObject({body:valid.body,concerns:[]});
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
    };
    expect(parseCachedBriefing(JSON.stringify(older), [10], [11])).toMatchObject({ question: older.question, facts: older.facts, impacts: older.impacts });
  });
});

describe("cached related media fields and team source pinning", () => {
  const base = { id: 11, title: "교통", provider: "지역지", category: "사회", url: "https://example.org/news", published_at: "2026-12-06", summary: null, ai_generated: false, summary_model: null };
  const cached = (related: unknown) => JSON.stringify({
    body: valid.body, unconfirmed: valid.unconfirmed, perspectives: valid.perspectives, concerns: valid.concerns, related,
    question: valid.question, facts: valid.facts, impacts: valid.impacts, thought_start: valid.thought_start,
  });

  it("keeps optional image_url and video_url on related items", () => {
    const read = parseCachedBriefing(cached([{ ...base, image_url: "https://example.org/a.jpg", video_url: "https://example.org/v" }]), [10], [11]);
    expect(read?.related).toEqual([{ ...base, image_url: "https://example.org/a.jpg", video_url: "https://example.org/v" }]);
    const nullMedia = parseCachedBriefing(cached([{ ...base, image_url: null, video_url: null }]), [10], [11]);
    expect(nullMedia?.related).toEqual([{ ...base, image_url: null, video_url: null }]);
  });

  it("drops a related item whose media field is neither null nor a bounded URL string", () => {
    expect(parseCachedBriefing(cached([{ ...base, image_url: "" }]), [10], [11])?.related).toEqual([]);
    expect(parseCachedBriefing(cached([{ ...base, video_url: 5 }]), [10], [11])?.related).toEqual([]);
    // An unknown extra key still rejects the item, as before.
    expect(parseCachedBriefing(cached([{ ...base, caption: "x" }]), [10], [11])?.related).toEqual([]);
  });

  it("pins source articles into team related lists only when the caller allows it", () => {
    const pinned = [{ ...base, id: 10, url: "https://example.org/original" }];
    expect(parseCachedBriefing(cached(pinned), [10], [10])?.related).toEqual([]);
    expect(parseCachedBriefing(cached(pinned), [10], [10], [], undefined, { allowSourceIdsInRelated: true })?.related).toEqual(pinned);
    // Non-source related items keep working with and without the flag.
    const both = [{ ...base, id: 10, url: "https://example.org/original" }, base];
    expect(parseCachedBriefing(cached(both), [10], [10, 11], [], undefined, { allowSourceIdsInRelated: true })?.related?.map(item => item.id)).toEqual([10, 11]);
  });
});
