-- Prism sample feed: six fictional, public placeholder articles for internal testers.
-- Idempotent: articles.url is UNIQUE, so re-running inserts nothing new.
-- fetched_at 1792972800 = 2026-10-26T00:00:00Z = 2026-10-26T09:00:00+09:00.
INSERT OR IGNORE INTO articles(url,title,provider,category,published_at,fetched_at) VALUES('https://example.com/prism-sample/1','[샘플] 가상의 시의회, 회의록 공개 방식 논의','Prism 샘플','정치','2026-10-26T09:00:00+09:00',1792972800);
INSERT OR IGNORE INTO articles(url,title,provider,category,published_at,fetched_at) VALUES('https://example.com/prism-sample/2','[샘플] 가상의 지역 상권, 배달 수수료 의견 수렴','Prism 샘플','경제','2026-10-26T09:00:00+09:00',1792972800);
INSERT OR IGNORE INTO articles(url,title,provider,category,published_at,fetched_at) VALUES('https://example.com/prism-sample/3','[샘플] 가상의 학교, 등굣길 안전 캠페인 진행','Prism 샘플','사회','2026-10-26T09:00:00+09:00',1792972800);
INSERT OR IGNORE INTO articles(url,title,provider,category,published_at,fetched_at) VALUES('https://example.com/prism-sample/4','[샘플] 가상의 스타트업, 접근성 개선 앱 시범 운영','Prism 샘플','과학·기술','2026-10-26T09:00:00+09:00',1792972800);
INSERT OR IGNORE INTO articles(url,title,provider,category,published_at,fetched_at) VALUES('https://example.com/prism-sample/5','[샘플] 가상의 연구팀, 개인정보 보호 가이드 초안 공유','Prism 샘플','과학·기술','2026-10-26T09:00:00+09:00',1792972800);
INSERT OR IGNORE INTO articles(url,title,provider,category,published_at,fetched_at) VALUES('https://example.com/prism-sample/6','[샘플] 가상의 도서관, 주말 독서 모임 개설','Prism 샘플','문화','2026-10-26T09:00:00+09:00',1792972800);
