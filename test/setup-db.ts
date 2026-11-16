/// <reference types="vite/client" />
import articleBodyMigration from "../migrations/0003_article_bodies.sql?raw";
import issueClustersMigration from "../migrations/0004_issue_clusters.sql?raw";
import aiSummariesMigration from "../migrations/0005_ai_summaries.sql?raw";
import atomicIssueGenerationsMigration from "../migrations/0006_atomic_issue_generations.sql?raw";
import operationsIndexesMigration from "../migrations/0007_operations_indexes.sql?raw";
import figmaCategoriesMigration from "../migrations/0008_figma_categories.sql?raw";
import homeViewCursorsMigration from "../migrations/0009_home_view_cursors.sql?raw";
import commentsThreadsMigration from "../migrations/0010_comments_threads.sql?raw";
import commentsBackfillMigration from "../migrations/0011_comments_issue_backfill.sql?raw";
import commentsEditedAtMigration from "../migrations/0012_comments_edited_at.sql?raw";
import opinionMapMigration from "../migrations/0013_opinion_map.sql?raw";
import activityBriefingMigration from "../migrations/0014_activity_briefing.sql?raw";
import publicProfileMigration from "../migrations/0015_public_profile.sql?raw";
import issueArchiveMigration from "../migrations/0016_issue_archive.sql?raw";
import backfillStateMigration from "../migrations/0017_backfill_state.sql?raw";
import summaryBackoffMigration from "../migrations/0018_summary_backoff.sql?raw";
import articleRewritesMigration from "../migrations/0019_article_rewrites.sql?raw";
import anonymousIdentityMigration from "../migrations/0020_anonymous_identity.sql?raw";

export async function initializeSchema(db: D1Database): Promise<void> {
  await db.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY,email TEXT UNIQUE NOT NULL,password_hash TEXT NOT NULL,created_at INTEGER NOT NULL);
    CREATE TABLE sessions (token_hash TEXT PRIMARY KEY,user_id INTEGER NOT NULL REFERENCES users(id),expires_at INTEGER NOT NULL);
    CREATE TABLE articles (id INTEGER PRIMARY KEY,url TEXT UNIQUE NOT NULL,title TEXT NOT NULL,provider TEXT NOT NULL,category TEXT NOT NULL,published_at TEXT NOT NULL,fetched_at INTEGER NOT NULL);
    CREATE TABLE interests (user_id INTEGER NOT NULL REFERENCES users(id),category TEXT NOT NULL,PRIMARY KEY(user_id,category));
    CREATE TABLE saved (user_id INTEGER NOT NULL REFERENCES users(id),article_id INTEGER NOT NULL REFERENCES articles(id),PRIMARY KEY(user_id,article_id));
    CREATE TABLE comments (id INTEGER PRIMARY KEY,user_id INTEGER NOT NULL REFERENCES users(id),article_id INTEGER NOT NULL REFERENCES articles(id),body TEXT NOT NULL,created_at INTEGER NOT NULL);
    CREATE TABLE thoughts (id INTEGER PRIMARY KEY,user_id INTEGER NOT NULL REFERENCES users(id),article_id INTEGER REFERENCES articles(id),body TEXT NOT NULL,created_at INTEGER NOT NULL);
    CREATE TABLE auth_attempts (ip TEXT PRIMARY KEY,window_start INTEGER NOT NULL,count INTEGER NOT NULL);`);
  await db.batch(articleBodyMigration.split(";").map(sql => sql.trim()).filter(Boolean).map(sql => db.prepare(sql)));
  await db.batch(issueClustersMigration.split(";").map(sql => sql.trim()).filter(Boolean).map(sql => db.prepare(sql)));
  await db.batch(aiSummariesMigration.split(";").map(sql => sql.trim()).filter(Boolean).map(sql => db.prepare(sql)));
  await db.batch(atomicIssueGenerationsMigration.split(";").map(sql => sql.trim()).filter(Boolean).map(sql => db.prepare(sql)));
  await db.batch(operationsIndexesMigration.split(";").map(sql => sql.trim()).filter(Boolean).map(sql => db.prepare(sql)));
  await db.batch(figmaCategoriesMigration.split(";").map(sql => sql.trim()).filter(Boolean).map(sql => db.prepare(sql)));
  await db.batch(homeViewCursorsMigration.split(";").map(sql => sql.trim()).filter(Boolean).map(sql => db.prepare(sql)));
  await db.batch(commentsThreadsMigration.split(";").map(sql => sql.trim()).filter(Boolean).map(sql => db.prepare(sql)));
  await db.prepare(commentsBackfillMigration.replace(/^--.*$/gmu, "").trim()).run();
  await db.prepare(commentsEditedAtMigration.replace(/^--.*$/gmu, "").trim()).run();
  await db.batch(opinionMapMigration.split(";").map(sql => sql.trim()).filter(Boolean).map(sql => db.prepare(sql)));
  await db.batch(activityBriefingMigration.split(";").map(sql => sql.trim()).filter(Boolean).map(sql => db.prepare(sql)));
  await db.batch(publicProfileMigration.split(";").map(sql => sql.trim()).filter(Boolean).map(sql => db.prepare(sql)));
  await db.batch(issueArchiveMigration.split(";").map(sql => sql.trim()).filter(Boolean).map(sql => db.prepare(sql)));
  await db.batch(backfillStateMigration.replace(/^--.*$/gmu, "").split(";").map(sql => sql.trim()).filter(Boolean).map(sql => db.prepare(sql)));
  await db.batch(summaryBackoffMigration.replace(/^--.*$/gmu, "").split(";").map(sql => sql.trim()).filter(Boolean).map(sql => db.prepare(sql)));
  await db.batch(articleRewritesMigration.replace(/^--.*$/gmu, "").split(";").map(sql => sql.trim()).filter(Boolean).map(sql => db.prepare(sql)));
  await db.batch(anonymousIdentityMigration.replace(/^--.*$/gmu, "").split(";").map(sql => sql.trim()).filter(Boolean).map(sql => db.prepare(sql)));
}
