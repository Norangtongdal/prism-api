import { createServer } from "node:http";
import { thoughtMockOutput } from "./thought-mock-fixtures.mjs";

const server = createServer(async (request, response) => {
  if (request.method !== "POST" || request.url !== "/api/v1/chat/completions") {
    response.writeHead(404).end();
    return;
  }
  let raw = "";
  for await (const chunk of request) raw += chunk;
  const requestBody = JSON.parse(raw);
  const name = requestBody.response_format?.json_schema?.name ?? "";
  let output;
  if (name === "issue_briefing") output = {
    summary: "테스트 이슈의 핵심을 정리했어요.",
    body: ["첫 번째 근거를 확인할 수 있어요."],
    unconfirmed: [],
    perspectives: [],
    concerns: [],
    related_refs: [],
    fact_titles: ["배경", "대응"], related_reasons: [],
    question: "시험 감독과 평가 방식, 어디까지 손볼까요?",
    facts: [
      "세무사 시험 수석 합격자가 초소형 카메라와 생성형 AI로 부정행위를 했다고 자백했고, 다른 국가시험에서도 AI 스마트안경 부정행위가 잇따라 적발됐어요.",
      "정부는 감독과 탐지 장비를 늘리고, 최근 시험 결과도 다시 살펴보기로 했어요.",
    ],
    impacts: [
      { situation: "수험생", change: "감독이 강화되면 준비 방식이 달라질 수 있어요.", worry: "부정행위로 시험이 다시 치러질까 걱정돼요.", unknown: "재검토 대상 시험은 아직 정해지지 않았어요." },
      { situation: "대학생", change: "자격시험 응시 일정이 바뀔 수 있어요.", worry: "재응시까지 준비 기간이 부족할 수 있어요.", unknown: "일정 변경 여부는 아직 정해지지 않았어요." },
      { situation: "이미 합격한 사람", change: "합격 결과를 다시 확인받을 수 있어요.", worry: "자격 효력이 흔들릴까 걱정돼요.", unknown: "재검증 범위는 아직 정해지지 않았어요." },
    ],
  };
  else if (name === "comment_draft") output = { draft: "저는 여러 자료를 살펴보는 일이 중요하다고 생각해요." };
  else if (name === "thought_next" || name === "thought_draft") output = thoughtMockOutput(name, requestBody);
  else if (name === "thought_why") output = { question: "그 점이 먼저라고 본 이유는 무엇인가요?", hints: ["내 경험", "주변 사람", "공정함"] };
  else if (name === "thought_polish") {
    const user = requestBody.messages?.at(-1)?.content ?? "";
    const match = /"text":"((?:[^"\\]|\\.)*)"/u.exec(user);
    output = { text: match ? JSON.parse(`"${match[1]}"`).replace(/\s+/gu, " ").trim() : "" };
  }
  else if (name === "comment_questions") output = {
    questions: [
      "이 문제에서 가장 먼저 살펴볼 점은 무엇일까요?",
      "다른 관점에서 우선 살펴볼 점은 무엇일까요?",
    ],
    phrases: ["제 생각에는", "그 이유는", "한편으로는"],
    m07: [{ label: "경험", text: "이 문제를 직접 겪은 경험이 있나요?" }],
  };
  else if (name === "opinion_map") {
    const inputLine = requestBody.messages?.[1]?.content?.split("\n").find(line => line.startsWith("{")) ?? "{}";
    const input = JSON.parse(inputLine);
    const ids = input.comments?.map(comment => comment.id) ?? [];
    const half = Math.floor(ids.length / 2);
    const groups = [
      { name: "공공성", comment_ids: ids.slice(0, half), core_claim: "공공의 이익을 우선해야 해요.", reasons: ["공동체에 미치는 영향을 고려해야 해요."] },
      { name: "실행성", comment_ids: ids.slice(half), core_claim: "실행 가능한 대안이 필요해요.", reasons: ["현장에서 적용할 방법을 살펴야 해요."] },
    ];
    const commonIds = [ids[0], ids[half]].filter(id => id !== undefined);
    output = { groups, intersections: [{ group_a: "공공성", group_b: "실행성", common_points: ["문제 해결이 필요해요."], divergence: "우선하는 기준이 달라요." }],
      common_ground: commonIds.length === 2 ? [{ point: "주민 의견을 충분히 들어야 해요.", comment_ids: commonIds }] : [] };
  } else if (name === "comment_check") {
    const comment = requestBody.messages?.[1]?.content ?? "";
    const flagged = comment.includes("E2E_TONE_FLAG");
    output = {
      flagged,
      rewrite: flagged ? "표현을 조금 더 부드럽게 바꿔볼게요." : "",
    };
  }
  else if (name === "comment_rewrite") output = { rewrite: "서로 존중하며 의견을 나누고 싶어요." };
  else if (name === "article_report") output = {
    summary: "테스트 기사 요약입니다.", key_points: ["첫 번째 내용입니다.", "두 번째 내용입니다."],
    context: "테스트 맥락입니다.", unconfirmed: [],
  };
  else if (name === "article_rewrite") output = { body: ["테스트 기사 내용을 새롭게 정리했어요.", "확인 가능한 정보만 담았어요."] };
  else if (name === "issue_change_note") output = { change_note: "새로운 자료를 추가했어요." };
  else output = { summary: "테스트 요약입니다." };

  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify({
    model: "local/e2e-mock",
    choices: [{ message: { content: JSON.stringify(output) } }],
    usage: { cost: 0.000001 },
  }));
});
server.listen(Number(process.env.MOCK_PORT ?? 8788), "127.0.0.1", () => {
  console.log(`local AI mock listening on 127.0.0.1:${process.env.MOCK_PORT ?? 8788}`);
});
