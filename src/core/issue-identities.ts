export type IssueIdentityInput = { clusterKey: string };
export type ExistingIssueIdentity = { cluster_key: string; issue_id: number; live?: boolean };

// `existing` must carry every identity that is still addressable — the current
// generation and the persistent archive — so a new cluster anchored on an
// article id that an archived issue already holds under a different key can
// never mint a duplicate issue_id.
export function assignIssueIds(
  clusters: readonly IssueIdentityInput[],
  existing: readonly ExistingIssueIdentity[],
): Map<string, number> {
  const previousIds = new Map(existing.map(issue => [issue.cluster_key, issue.issue_id]));
  const used = new Set(existing.map(issue => issue.issue_id));
  const reservedKeys = new Set(clusters.map(cluster => Number(cluster.clusterKey)).filter(Number.isSafeInteger));
  let nextId = Math.max(0, ...existing.map(issue => issue.issue_id), ...reservedKeys) + 1;
  const assigned = new Map<string, number>();
  for (const cluster of clusters) {
    const oldId = previousIds.get(cluster.clusterKey);
    if (oldId !== undefined) {
      assigned.set(cluster.clusterKey, oldId);
      continue;
    }
    const keyId = Number(cluster.clusterKey);
    if (Number.isSafeInteger(keyId) && keyId > 0 && !used.has(keyId)) {
      used.add(keyId);
      assigned.set(cluster.clusterKey, keyId);
      continue;
    }
    while (used.has(nextId) || reservedKeys.has(nextId)) nextId += 1;
    used.add(nextId);
    assigned.set(cluster.clusterKey, nextId);
    nextId += 1;
  }
  return assigned;
}
