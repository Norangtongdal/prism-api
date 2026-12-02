export function thoughtMockOutput(kind, requestBody) {
  const content = requestBody.messages?.[1]?.content ?? "";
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
  if (kind === "thought_draft") {
    const answers = input.answers;
    const values = [
      answers.step1.value,
      ...answers.step2.keywords.filter(value => value !== "아직 모르겠어요"),
      answers.step2.clue ?? "",
      answers.step2.text,
      ...answers.step3.keywords.filter(value => value !== "아직 모르겠어요"),
      answers.step3.text,
    ].filter(Boolean);
    return { draft: `저는 ${values.join(" · ")}을 중심으로 생각해요.`.slice(0, 500) };
  }
  return null;
}
