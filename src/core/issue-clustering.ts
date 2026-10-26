import type { Category } from "../types";

export type ClusterInput = {
  id: number;
  category: Category;
  title: string;
  published_at: string;
  body: string;
};

export type IssueCluster = {
  clusterKey: string;
  title: string;
  category: Category;
  articleIds: number[];
  createdAt: number;
};
type AnalyzedArticle = { article: ClusterInput; timestamp: number; titleTokens: Set<string>; bodyTokens: Set<string> };

const TOKEN_PATTERN = /[\p{L}\p{N}]{2,}/gu;
export const ISSUE_WINDOW_SECONDS = 48 * 60 * 60;
export const MAX_CLUSTER_INPUTS = 150;
export const MAX_TEXT_CHARS = 20_000;
export const MAX_TOKENS_PER_FIELD = 256;
export const MAX_TOKEN_SCANS_PER_FIELD = 1_024;
export const MAX_PAIR_EXPANSIONS = 25_000;
export const MAX_PAIR_COMPARISONS = 2_048;

function tokens(value: string): Set<string> {
  const result = new Set<string>();
  let scanned = 0;
  for (const match of value.slice(0, MAX_TEXT_CHARS).normalize("NFKC").toLocaleLowerCase().matchAll(TOKEN_PATTERN)) {
    result.add(match[0]);
    scanned += 1;
    if (result.size >= MAX_TOKENS_PER_FIELD || scanned >= MAX_TOKEN_SCANS_PER_FIELD) break;
  }
  return result;
}

function sharedCount(left: Set<string>, right: Set<string>): number {
  let count = 0;
  for (const token of left) if (right.has(token)) count += 1;
  return count;
}

function sameIssue(left: AnalyzedArticle, right: AnalyzedArticle, titleShared: number): boolean {
  const bodyShared = sharedCount(left.bodyTokens, right.bodyTokens);
  const bodyOverlap = bodyShared / Math.max(1, Math.min(left.bodyTokens.size, right.bodyTokens.size));
  const titleDice = (2 * titleShared) / Math.max(1, left.titleTokens.size + right.titleTokens.size);
  return bodyShared >= 3 && bodyOverlap >= 0.1 && titleDice >= 0.35;
}

function root(parent: number[], value: number): number {
  let current = value;
  while (parent[current] !== current) {
    parent[current] = parent[parent[current]];
    current = parent[current];
  }
  return current;
}

export function clusterArticles(
  articles: readonly ClusterInput[],
  nowSeconds: number,
  windowSeconds = ISSUE_WINDOW_SECONDS,
): IssueCluster[] {
  if (!Number.isSafeInteger(nowSeconds) || !Number.isSafeInteger(windowSeconds) || windowSeconds < 1) return [];
  const unique = new Map<number, { article: ClusterInput; timestamp: number }>();
  for (const article of articles) {
    const timestamp = Math.floor(Date.parse(article.published_at) / 1000);
    if (!Number.isSafeInteger(article.id) || !Number.isFinite(timestamp)) continue;
    if (timestamp < nowSeconds - windowSeconds || timestamp > nowSeconds + 300) continue;
    unique.set(article.id, { article, timestamp });
  }

  const selected = [...unique.values()]
    .sort((a, b) => b.timestamp - a.timestamp || b.article.id - a.article.id)
    .slice(0, MAX_CLUSTER_INPUTS)
    .sort((a, b) => a.timestamp - b.timestamp || a.article.id - b.article.id);
  const ordered = selected
    .map(entry => ({ ...entry, titleTokens: tokens(entry.article.title), bodyTokens: tokens(entry.article.body) }))
    .filter(entry => entry.titleTokens.size > 0 && entry.bodyTokens.size > 0);
  const parents = ordered.map((_, index) => index);
  const postings = new Map<string, number[]>();
  for (let index = 0; index < ordered.length; index += 1) {
    for (const token of ordered[index].titleTokens) {
      const posting = postings.get(token);
      if (posting) posting.push(index);
      else postings.set(token, [index]);
    }
  }
  const pairCounts = new Map<string, { left: number; right: number; shared: number }>();
  let expansions = 0;
  const orderedPostings = [...postings.entries()].sort((a, b) => a[1].length - b[1].length || a[0].localeCompare(b[0]));
  let expansionCapReached = false;
  for (const [, indices] of orderedPostings) {
    for (let leftIndex = 0; leftIndex < indices.length; leftIndex += 1) {
      for (let rightIndex = leftIndex + 1; rightIndex < indices.length; rightIndex += 1) {
        if (expansions >= MAX_PAIR_EXPANSIONS) {
          expansionCapReached = true;
          break;
        }
        expansions += 1;
        const left = indices[leftIndex];
        const right = indices[rightIndex];
        if (ordered[right].timestamp - ordered[left].timestamp > windowSeconds) continue;
        const key = `${left}:${right}`;
        const pair = pairCounts.get(key);
        if (pair) pair.shared += 1;
        else pairCounts.set(key, { left, right, shared: 1 });
      }
      if (expansionCapReached) break;
    }
    if (expansionCapReached) break;
  }
  const candidatePairs = [...pairCounts.values()]
    .filter(pair => pair.shared >= 2)
    .sort((a, b) => b.shared - a.shared || ordered[a.left].article.id - ordered[b.left].article.id || ordered[a.right].article.id - ordered[b.right].article.id)
    .slice(0, MAX_PAIR_COMPARISONS);
  for (const pair of candidatePairs) {
    if (!sameIssue(ordered[pair.left], ordered[pair.right], pair.shared)) continue;
    const leftRoot = root(parents, pair.left);
    const rightRoot = root(parents, pair.right);
    if (leftRoot !== rightRoot) parents[Math.max(leftRoot, rightRoot)] = Math.min(leftRoot, rightRoot);
  }

  const groups = new Map<number, ClusterInput[]>();
  ordered.forEach((entry, index) => {
    const groupRoot = root(parents, index);
    groups.set(groupRoot, [...(groups.get(groupRoot) ?? []), entry.article]);
  });
  return [...groups.values()]
    .filter(group => group.length > 1)
    .map(group => {
      const sorted = group.sort((a, b) => a.id - b.id);
      const anchor = sorted[0];
      return { clusterKey: String(anchor.id), title: anchor.title, category: anchor.category, articleIds: sorted.map(item => item.id), createdAt: nowSeconds };
    })
    .sort((a, b) => Number(a.clusterKey) - Number(b.clusterKey));
}
