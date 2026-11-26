PRAGMA foreign_keys=ON;
INSERT OR IGNORE INTO users(id,email,password_hash,created_at,nickname,is_anonymous,device_key)
VALUES
  (91001,'e2e-one@local.invalid','mock-hash',1,'E2E 하나',1,'e2e-device-00000001'),
  (91002,'e2e-two@local.invalid','mock-hash',1,'E2E 둘',1,'e2e-device-00000002');
INSERT OR IGNORE INTO articles(id,url,title,provider,category,published_at,fetched_at,image_url,summary,summary_model)
VALUES
  (91101,'https://e2e.local/photo','사진 있는 테스트 이슈 자료','E2E','사회','2026-11-24',1,'https://img1.daumcdn.net/thumb/S1200x630/?fname=https://t1.daumcdn.net/news/202611/19/hani/20261119222125521fagf.jpg',NULL,NULL),
  (91102,'https://e2e.local/no-photo','사진 없는 테스트 이슈 자료','E2E','사회','2026-11-24',1,NULL,NULL,NULL),
  (91103,'https://e2e.local/no-summary','관점 요약 없는 테스트 자료','E2E','사회','2026-11-24',1,NULL,NULL,NULL),
  (91104,'https://e2e.local/many-comments','의견 지도 테스트 자료','E2E','사회','2026-11-24',1,NULL,NULL,NULL),
  (91105,'https://e2e.local/zero-comments','댓글 없는 테스트 자료','E2E','사회','2026-11-24',1,NULL,NULL,NULL);
INSERT OR IGNORE INTO issues(id,cluster_key,title,category,created_at,updated_at)
VALUES
  (91201,'e2e-photo','사진 있는 이슈','사회',1,1),
  (91202,'e2e-no-photo','사진 없는 이슈','사회',1,1),
  (91203,'e2e-no-perspective-summary','관점 요약 없는 이슈','사회',1,1),
  (91204,'e2e-zero-comments','댓글 0개 이슈','사회',1,1),
  (91205,'e2e-opinion-map','댓글 15개 이상 의견 지도 이슈','사회',1,1);
INSERT OR IGNORE INTO issue_articles(issue_id,article_id)
VALUES (91201,91101),(91202,91102),(91203,91103),(91204,91105),(91205,91104);
INSERT OR IGNORE INTO issue_generation_issues(generation_id,issue_id,cluster_key,title,category,created_at,updated_at,summary,summary_model,briefing_data)
SELECT 'legacy',id,cluster_key,title,category,created_at,updated_at,
       CASE WHEN id=91203 THEN NULL ELSE 'E2E 관점 요약입니다.' END,NULL,
       CASE WHEN id=91201 THEN '{"body":["확인된 자료를 바탕으로 이슈를 정리했어요."],"unconfirmed":[],"perspectives":[],"concerns":[],"related":[],"question":"이 이슈에서 무엇을 먼저 살펴볼까요?","facts":["지자체가 주말 도심 차량 통행 제한을 검토한다고 밝혔고, 인근 지자체로도 논의가 번지고 있어요.","지자체는 적용 구간과 예외 차량을 다시 확인하고, 주민 의견을 받은 뒤 결정하기로 했어요."],"impacts":[{"situation":"출퇴근 직장인","change":"주말 이동 경로가 바뀔 수 있어요.","worry":"대체 교통비가 늘 수 있어요.","unknown":"적용 시간대는 아직 정해지지 않았어요."},{"situation":"대중교통 이용자","change":"버스와 지하철이 덜 붐빌 수 있어요.","worry":"배차가 조정되면 기다리는 시간이 길어질 수 있어요.","unknown":"노선 조정 여부는 아직 정해지지 않았어요."},{"situation":"주말 상인","change":"손님이 오는 방식이 달라질 수 있어요.","worry":"주말 매출이 줄 수 있어요.","unknown":"지원 방안은 아직 발표되지 않았어요."}],"applies_to":"대한민국의 20대도 상황에 따라 영향을 받을 수 있어요.","thought_start":{"question":"이 이슈에서 가장 신경 쓰이는 점은 무엇인가요?","issues":["생활 방식 변화","비용 부담","일정 변화","지원 여부"]}}' ELSE NULL END
FROM issues WHERE id BETWEEN 91201 AND 91205;
INSERT OR IGNORE INTO issue_generation_articles(generation_id,cluster_key,article_id)
SELECT 'legacy',i.cluster_key,ia.article_id FROM issue_articles ia JOIN issues i ON i.id=ia.issue_id
WHERE i.id BETWEEN 91201 AND 91205;
INSERT OR IGNORE INTO comments(id,user_id,article_id,issue_id,parent_id,body,created_at,nickname_snapshot) VALUES
  (91301,91002,91104,91205,NULL,'E2E 의견 댓글 1',101,'E2E 둘'),
  (91302,91001,91104,91205,NULL,'E2E 의견 댓글 2',102,'E2E 하나'),
  (91303,91002,91104,91205,NULL,'E2E 의견 댓글 3',103,'E2E 둘'),
  (91304,91001,91104,91205,NULL,'E2E 의견 댓글 4',104,'E2E 하나'),
  (91305,91002,91104,91205,NULL,'E2E 의견 댓글 5',105,'E2E 둘'),
  (91306,91001,91104,91205,NULL,'E2E 의견 댓글 6',106,'E2E 하나'),
  (91307,91002,91104,91205,NULL,'E2E 의견 댓글 7',107,'E2E 둘'),
  (91308,91001,91104,91205,NULL,'E2E 의견 댓글 8',108,'E2E 하나'),
  (91309,91002,91104,91205,NULL,'E2E 의견 댓글 9',109,'E2E 둘'),
  (91310,91001,91104,91205,NULL,'E2E 의견 댓글 10',110,'E2E 하나'),
  (91311,91002,91104,91205,NULL,'E2E 의견 댓글 11',111,'E2E 둘'),
  (91312,91001,91104,91205,NULL,'E2E 의견 댓글 12',112,'E2E 하나'),
  (91313,91002,91104,91205,NULL,'E2E 의견 댓글 13',113,'E2E 둘'),
  (91314,91001,91104,91205,NULL,'E2E 의견 댓글 14',114,'E2E 하나'),
  (91315,91002,91104,91205,NULL,'E2E 의견 댓글 15',115,'E2E 둘');
INSERT OR IGNORE INTO opinion_map_analyses(issue_id,analyzed_at,public_comment_count,result)
VALUES(91205,200,15,'{"groups":[{"id":"g1","name":"공공성","comment_ids":[91301,91302,91303,91304,91305,91306,91307,91308],"core_claim":"공공의 이익을 살펴야 해요.","reasons":["공동체 영향을 생각해야 해요."]},{"id":"g2","name":"실행성","comment_ids":[91309,91310,91311,91312,91313,91314,91315],"core_claim":"현실적인 실행이 필요해요.","reasons":["적용 가능성을 따져야 해요."]}],"intersections":[{"group_a":"공공성","group_b":"실행성","common_points":["문제를 해결해야 해요."],"divergence":"우선 기준이 달라요."}]}');
