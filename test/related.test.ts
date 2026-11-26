import { describe, expect, it } from "vitest";
import { hasRelatedTitle } from "../src/core/related";

describe("title-based recommendations", () => {
  const issue = "K팝 공연장 건립 계획";
  const source = "서울 아레나 재원 조달";

  it("does not recommend unrelated articles from the same culture pool", () => {
    const titles = ["어린이집 업무 협약 체결", "지역 문화행사 개최", "공연장 공연장 공연장"];
    expect(titles.filter(title => hasRelatedTitle(title, [issue, source]))).toEqual([]);
  });

  it("requires overlap with one actual title rather than pooling unrelated fragments", () => {
    expect(hasRelatedTitle("Ｋ팝 공연장 건립 논의", [issue])).toBe(true);
    expect(hasRelatedTitle("아레나 재원 조달 논의", [issue, source])).toBe(true);
    expect(hasRelatedTitle("공연장 재원", [issue, source])).toBe(false);
  });

  it("rejects empty evidence and sparse shared wording", () => {
    expect(hasRelatedTitle(issue, [])).toBe(false);
    expect(hasRelatedTitle("", [issue])).toBe(false);
    expect(hasRelatedTitle("지역 문화 독서 동아리 운영 일정 공개", ["지역 문화 공연장 관객 수요 조사"])).toBe(false);
  });
});
