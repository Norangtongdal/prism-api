import type { BoothEvent, BoothSurveyAnswers } from "../core/booth";

export type BoothStatus = { survey_at: number | null };

export async function boothStatus(db: D1Database, user: number, issueId: number): Promise<BoothStatus> {
  const row = await db.prepare("SELECT submitted_at FROM booth_surveys WHERE user_id=? AND issue_id=?")
    .bind(user, issueId).first<{ submitted_at: number }>();
  return { survey_at: row?.submitted_at ?? null };
}

/** Re-submission replaces the answers; the first submission time is kept. */
export async function saveBoothSurvey(db: D1Database, user: number, issueId: number, answers: BoothSurveyAnswers): Promise<number> {
  const now = Math.floor(Date.now() / 1000);
  const row = await db.prepare(`INSERT INTO booth_surveys(user_id,issue_id,answers_json,submitted_at) VALUES(?,?,?,?)
      ON CONFLICT(user_id,issue_id) DO UPDATE SET answers_json=excluded.answers_json
      RETURNING submitted_at`)
    .bind(user, issueId, JSON.stringify(answers), now).first<{ submitted_at: number }>();
  return row?.submitted_at ?? now;
}

export async function recordBoothEvents(db: D1Database, user: number, issueId: number, events: BoothEvent[]): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  await db.batch(events.map(event => db.prepare("INSERT INTO booth_events(user_id,issue_id,step,action,value,created_at) VALUES(?,?,?,?,?,?)")
    .bind(user, issueId, event.step, event.action, event.value, now)));
}
