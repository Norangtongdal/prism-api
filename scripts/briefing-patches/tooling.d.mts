// Types for the plain-Node patch tool; the module itself is .mjs so it can run
// without a TypeScript runtime.
export type PatchTarget = {
  issue_id: number;
  pool: "live" | "archived";
  before_sha256: string;
  after: { question: string; facts: string[]; impacts: Array<{ situation: string; change: string; worry: string; unknown: string }> };
};
export type PatchManifest = { expected_count: number; targets: PatchTarget[] };
export type SnapshotRow = { id: number; pool: "live" | "archived"; briefing_data: string; hidden?: number };
export function snapshotSql(ids: number[]): string;
export function mergeFields(before: Record<string, unknown>, after: Record<string, unknown>): Record<string, unknown>;
export function applyStatement(entry: PatchTarget, beforeText: string): string;
export function rollbackStatement(entry: PatchTarget, beforeText: string): string;
export function precheckSql(manifest: PatchManifest, snapshot: SnapshotRow[]): string;
export function targetGuard(entry: PatchTarget): string;
export function build(manifest: PatchManifest, snapshot: SnapshotRow[]): { problems: string[]; apply: string[]; rollback: string[]; precheck: string; merged: Array<{ issue_id: number; merged: Record<string, unknown> }> };
