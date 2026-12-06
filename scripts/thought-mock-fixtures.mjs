export function thoughtMockOutput(kind, requestBody) {
  const content = requestBody.messages?.[1]?.content ?? "";
  if (kind === "thought_draft") {
    const answers = [...content.matchAll(/^   답: (.+)$/gmu)].map(match => match[1]);
    if (!answers.length) {
      const data = JSON.parse(content.split("[사용자 답변]\n").at(-1).split("\n<<<END")[0]).answers;
      answers.push(data.step1.value, data.step2.text || data.step2.keywords.join(", "));
    }
    const next = answers[1] ? ` 다음으로 ${answers[1].slice(0, 80)}에 대해 생각했습니다.` : "";
    return { draft: `저는 ${answers[0].slice(0, 80)}에 주목했습니다.${next}` };
  }
  const input = JSON.parse(content.slice(content.indexOf("\n") + 1));
  if (kind === "thought_next") {
    return input.step === 2
      ? {
        question: "선택한 쟁점에서 무엇을 더 살펴보고 싶나요?",
        keywords: ["영향받는 사람", "기대되는 점", "걱정되는 점"],
        clues: ["관련 기술 살펴보기", "현재 기준 알아보기", "다른 사례 찾아보기"],
      }
      // Passes the API quality rules (DEC-261202-feedback-round): natural
      // ending, no keyword repeating the step-2 pick.
      : {
        question: "그 점을 판단하려면 어떤 기준이 필요할까요?",
        keywords: ["필요한 기준", "확인할 자료", "남은 우려"],
        clues: ["공정성 기준", "실행 가능성", "관련 통계"],
      };
  }
  return null;
}
