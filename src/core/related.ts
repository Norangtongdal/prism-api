function titleTokens(title: string): Set<string> {
  return new Set(title.slice(0, 1024).normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]{2,}/gu));
}

// Title overlap is a recommendation signal, not proof that two reports cover the same event.
export function hasRelatedTitle(candidateTitle: string, referenceTitles: readonly string[]): boolean {
  const candidate = titleTokens(candidateTitle);
  if (candidate.size < 2) return false;
  return referenceTitles.some(title => {
    const reference = titleTokens(title);
    let shared = 0;
    for (const token of reference) if (candidate.has(token)) shared++;
    return shared >= 2 && (2 * shared) / (candidate.size + reference.size) >= 0.5;
  });
}
