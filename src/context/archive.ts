/**
 * Archive of messages removed by compaction, searchable by the model (the recall tool). Because old
 * messages stay retrievable, compaction can be aggressive without permanently losing details.
 * Ranking is a small BM25-style keyword score; no embeddings or extra services needed.
 */

export interface ArchiveEntry {
  id: number;
  text: string;
}

const STOP = new Set('the a an and or of to in on for with is are was were be it this that at by from as if then else not no do does did i you we they he she'.split(' '));

export function tokenize(s: string): string[] {
  return (s.toLowerCase().match(/[a-z0-9_$][a-z0-9_$.-]*/g) ?? [])
    .flatMap((t) => [t, ...t.split(/[._-]+/)])
    .filter((t) => t.length >= 2 && !STOP.has(t));
}

export class ConversationArchive {
  private entries: ArchiveEntry[] = [];
  private nextId = 1;

  constructor(private readonly maxTotalChars = 2_000_000) {}

  add(texts: string[]): void {
    for (const text of texts) if (text.trim()) this.entries.push({ id: this.nextId++, text });
    let total = this.entries.reduce((s, e) => s + e.text.length, 0);
    while (total > this.maxTotalChars && this.entries.length > 1) total -= this.entries.shift()!.text.length;
  }

  get size(): number {
    return this.entries.length;
  }

  clear(): void {
    this.entries = [];
    this.nextId = 1;
  }

  /** Best matching entries for a query, formatted for the model. */
  search(query: string, maxResults: number, maxChars: number): string {
    if (!this.entries.length) return 'Nothing has been archived yet: no older messages were compacted in this task.';
    const terms = [...new Set(tokenize(query))];
    if (!terms.length) return 'Give some keywords to search for (names, file paths, error messages).';
    const docs = this.entries.map((e) => ({ e, tokens: tokenize(e.text) }));
    const avgLen = docs.reduce((s, d) => s + d.tokens.length, 0) / docs.length || 1;
    const df = new Map<string, number>();
    for (const t of terms) df.set(t, docs.filter((d) => d.tokens.includes(t)).length);
    const phrase = query.trim().toLowerCase();
    const scored = docs
      .map((d) => {
        let score = 0;
        for (const t of terms) {
          const tf = d.tokens.filter((x) => x === t).length;
          if (!tf) continue;
          const idf = Math.log(1 + (docs.length - df.get(t)! + 0.5) / (df.get(t)! + 0.5));
          score += idf * ((tf * 2.2) / (tf + 1.2 * (0.25 + (0.75 * d.tokens.length) / avgLen)));
        }
        if (phrase.length > 3 && d.e.text.toLowerCase().includes(phrase)) score += 3;
        return { e: d.e, score };
      })
      .filter((s) => s.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, maxResults);
    if (!scored.length) return `No archived messages match "${query}".`;
    const per = Math.max(400, Math.floor(maxChars / scored.length));
    return scored
      .map(({ e }) => `--- archived message #${e.id} ---\n${focusExcerpt(e.text, terms, per)}`)
      .join('\n\n');
  }

  toJSON(): { nextId: number; entries: ArchiveEntry[] } {
    return { nextId: this.nextId, entries: this.entries };
  }

  static from(json: unknown): ConversationArchive {
    const a = new ConversationArchive();
    const j = json as { nextId?: number; entries?: ArchiveEntry[] } | undefined;
    if (j && Array.isArray(j.entries)) {
      a.entries = j.entries.filter((e) => typeof e?.id === 'number' && typeof e.text === 'string');
      a.nextId = Math.max(j.nextId ?? 1, ...a.entries.map((e) => e.id + 1), 1);
    }
    return a;
  }
}

/** The part of a long text around the first matching term. */
function focusExcerpt(text: string, terms: string[], maxChars: number): string {
  if (text.length <= maxChars) return text;
  const lower = text.toLowerCase();
  const hit = terms.map((t) => lower.indexOf(t)).filter((i) => i >= 0).sort((a, b) => a - b)[0] ?? 0;
  const start = Math.max(0, Math.min(hit - Math.floor(maxChars / 3), text.length - maxChars));
  return `${start > 0 ? '…' : ''}${text.slice(start, start + maxChars)}${start + maxChars < text.length ? '…' : ''}`;
}
