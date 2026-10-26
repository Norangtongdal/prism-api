export type IssueIdentityInput = { clusterKey: string };
export type ExistingIssueIdentity = { cluster_key: string; issue_id: number };

export function assignIssueIds(
  clusters: readonly IssueIdentityInput[],
  existing: readonly ExistingIssueIdentity[],
): Map<string, number> {
  const previousIds = new Map(existing.map(issue => [issue.cluster_key, issue.issue_id]));
  const preserved = clusters.flatMap(cluster => {
    const id = previousIds.get(cluster.clusterKey);
    return id === undefined ? [] : [id];
  });
  const used = new Set(preserved);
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
