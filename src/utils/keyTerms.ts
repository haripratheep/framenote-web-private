export const MAX_KEY_TERMS = 20;

export interface ParsedKeyTerms {
  terms: string[];
  normalized: string;
  truncatedCount: number;
}

export function parseKeyTerms(raw: string, maxTerms = MAX_KEY_TERMS): ParsedKeyTerms {
  const seen = new Set<string>();
  const allUnique: string[] = [];

  for (const part of raw.split(',')) {
    const cleaned = part.trim().replace(/\s+/g, ' ');
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    allUnique.push(cleaned);
  }

  const kept = allUnique.slice(0, maxTerms);
  return {
    terms: kept,
    normalized: kept.join(', '),
    truncatedCount: Math.max(0, allUnique.length - maxTerms),
  };
}
