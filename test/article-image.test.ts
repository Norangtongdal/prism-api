import { describe, expect, it } from "vitest";
import { parseDaumArticle } from "../src/core/daum-html";
import { IMAGE_HOSTS, safeImageUrl } from "../src/core/validation";
import { earliestImage } from "../src/adapters/issues";

// Observed in a live Daum article (og:image of https://v.daum.net/v/20261119222124794).
const OBSERVED = "https://img1.daumcdn.net/thumb/S1200x630/?fname=https://t1.daumcdn.net/news/202611/19/hani/20261119222125521fagf.jpg";

function articleWith(ogImage: string): string {
  return `<html><head>
    <meta property="og:title" content="연구용 기사 제목" />
    <meta property="og:site_name" content="Daum · 연합뉴스" />
    <meta property="og:regDate" content="20261027000204" />
    <meta property="og:image" content="${ogImage}" />
  </head><body>
    <p dmcf-ptype="general">본문 첫 문장입니다.</p>
  </body></html>`;
}

describe("article representative image", () => {
  it("accepts only https URLs on the observed Daum image hosts", () => {
    expect(IMAGE_HOSTS).toEqual(["img1.daumcdn.net", "t1.daumcdn.net"]);
    expect(safeImageUrl(OBSERVED)).toBe(true);
    expect(safeImageUrl("https://t1.daumcdn.net/news/202611/19/a.jpg")).toBe(true);
    expect(safeImageUrl("http://t1.daumcdn.net/news/a.jpg")).toBe(false);
    expect(safeImageUrl("https://evil.example.com/a.jpg")).toBe(false);
    expect(safeImageUrl("https://user:pw@t1.daumcdn.net/a.jpg")).toBe(false);
    expect(safeImageUrl("https://t1.daumcdn.net/a b.jpg")).toBe(false);
    expect(safeImageUrl(`https://t1.daumcdn.net/${"a".repeat(1000)}`)).toBe(false);
    expect(safeImageUrl(undefined)).toBe(false);
    expect(safeImageUrl(null)).toBe(false);
  });

  it("extracts og:image during the existing article parse and drops invalid ones", () => {
    expect(parseDaumArticle(articleWith(OBSERVED), "연합뉴스").image).toBe(OBSERVED);
    expect(parseDaumArticle(articleWith("https://cdn.other-press.kr/a.jpg"), "연합뉴스").image).toBeNull();
    expect(parseDaumArticle(articleWith("http://t1.daumcdn.net/a.jpg"), "연합뉴스").image).toBeNull();
    const withoutImage = articleWith("").replace(/<meta property="og:image"[^>]*>/, "");
    expect(parseDaumArticle(withoutImage, "연합뉴스").image).toBeNull();
  });

  it("picks the earliest-published article's image, ties by id, and skips articles without one", () => {
    const articles = [
      { id: 3, published_at: "2026-11-19T10:00:00+09:00", image_url: "https://t1.daumcdn.net/late.jpg" },
      { id: 2, published_at: "2026-11-19T09:00:00+09:00", image_url: null },
      { id: 5, published_at: "2026-11-19T08:00:00+09:00", image_url: "https://t1.daumcdn.net/early.jpg" },
      { id: 4, published_at: "2026-11-19T08:00:00+09:00", image_url: "https://t1.daumcdn.net/tie.jpg" },
    ];
    expect(earliestImage(articles)).toBe("https://t1.daumcdn.net/tie.jpg");
    expect(earliestImage([{ id: 1, published_at: "2026-11-19T08:00:00+09:00", image_url: null }])).toBeNull();
    expect(earliestImage([])).toBeNull();
  });
});
