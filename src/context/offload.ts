/**
 * Context offloading: long tool output is kept outside the context (with an id) and the model gets a short
 * excerpt; it can fetch any part later with the read_output tool. Nothing is lost, but little is spent.
 */

export interface StoredOutput {
  id: number;
  label: string;
  text: string;
}

export class OutputStore {
  private items: StoredOutput[] = [];
  private nextId = 1;

  constructor(
    private readonly maxTotalChars = 1_500_000,
    private readonly maxItemChars = 1_000_000,
  ) {}

  add(label: string, text: string): number {
    const id = this.nextId++;
    const body = text.length > this.maxItemChars ? `${text.slice(0, this.maxItemChars)}\n…[truncated]` : text;
    this.items.push({ id, label, text: body });
    let total = this.items.reduce((s, i) => s + i.text.length, 0);
    while (total > this.maxTotalChars && this.items.length > 1) total -= this.items.shift()!.text.length;
    return id;
  }

  get(id: number): StoredOutput | undefined {
    return this.items.find((i) => i.id === id);
  }

  get size(): number {
    return this.items.length;
  }

  clear(): void {
    this.items = [];
    this.nextId = 1;
  }

  toJSON(): { nextId: number; items: StoredOutput[] } {
    return { nextId: this.nextId, items: this.items };
  }

  static from(json: unknown): OutputStore {
    const store = new OutputStore();
    const j = json as { nextId?: number; items?: StoredOutput[] } | undefined;
    if (j && Array.isArray(j.items)) {
      store.items = j.items.filter((i) => typeof i?.id === 'number' && typeof i.text === 'string');
      store.nextId = Math.max(j.nextId ?? 1, ...store.items.map((i) => i.id + 1), 1);
    }
    return store;
  }
}

const IMPORTANT =
  /\b(?:errors?|fail(?:s|ed|ure|ing)?|exception|traceback|warn(?:ing)?s?|fatal|panic|assert(?:ion)?|cannot|can't|not found|undefined|denied|refused|segmentation|abort(?:ed)?)\b|ERR!|✗|✖/i;

function numbered(lines: string[], i: number): string {
  const line = lines[i];
  return `${i + 1}| ${line.length > 300 ? `${line.slice(0, 300)}…` : line}`;
}

/**
 * Short, line-numbered excerpt of a long output. "errors" keeps the beginning, the end, and lines that
 * look like errors/warnings (latest first); "head" keeps the beginning (search results, listings).
 */
export function excerptOutput(text: string, maxChars: number, focus: 'errors' | 'head' = 'errors'): { excerpt: string; totalLines: number } {
  const lines = text.split(/\r?\n/);
  const n = lines.length;
  const keep = new Set<number>();
  let size = 0;
  const take = (i: number): boolean => {
    if (i < 0 || i >= n || keep.has(i)) return true;
    const cost = Math.min(lines[i].length, 300) + 8;
    if (size + cost > maxChars) return false;
    keep.add(i);
    size += cost;
    return true;
  };

  if (focus === 'head') {
    for (let i = 0; i < n && take(i); i++);
  } else {
    for (let i = 0; i < Math.min(3, n); i++) take(i);
    for (let i = Math.max(0, n - 12); i < n; i++) take(i);
    // Error-like lines with one line of context, the most recent first.
    for (let i = n - 1; i >= 0; i--) {
      if (!IMPORTANT.test(lines[i])) continue;
      if (!take(i)) break;
      take(i - 1);
      take(i + 1);
    }
  }

  const sorted = [...keep].sort((a, b) => a - b);
  const out: string[] = [];
  let prev = -1;
  for (const i of sorted) {
    if (i > prev + 1) out.push(`…[${i - prev - 1} lines omitted]…`);
    out.push(numbered(lines, i));
    prev = i;
  }
  if (prev < n - 1) out.push(`…[${n - 1 - prev} lines omitted]…`);
  return { excerpt: out.join('\n'), totalLines: n };
}

/** Lines start..end (1-based, inclusive) with line numbers, within maxChars. */
export function sliceLines(text: string, start: number | undefined, end: number | undefined, maxChars: number): string {
  const lines = text.split(/\r?\n/);
  const from = Math.min(Math.max(start ?? 1, 1), lines.length);
  const to = Math.min(Math.max(end ?? lines.length, from), lines.length);
  const out: string[] = [];
  let size = 0;
  let last = from - 1;
  for (let i = from - 1; i < to; i++) {
    const line = numbered(lines, i);
    if (size + line.length + 1 > maxChars && out.length) break;
    out.push(line);
    size += line.length + 1;
    last = i + 1;
  }
  const more = last < to ? `\n[Stopped at line ${last} to fit the context window; ask for start_line=${last + 1} to continue.]` : '';
  return `Lines ${from}-${last} of ${lines.length}:\n${out.join('\n')}${more}`;
}

/** Lines matching a regex, with line numbers, within maxChars. */
export function grepLines(text: string, pattern: string, maxChars: number, maxMatches = 80): string {
  let re: RegExp;
  try {
    re = new RegExp(pattern, 'i');
  } catch (e) {
    throw new Error(`Invalid regular expression: ${(e as Error).message}`);
  }
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  let size = 0;
  let count = 0;
  for (let i = 0; i < lines.length; i++) {
    if (!re.test(lines[i])) continue;
    count++;
    const line = numbered(lines, i);
    if (out.length >= maxMatches || size + line.length + 1 > maxChars) continue;
    out.push(line);
    size += line.length + 1;
  }
  if (!count) return `No lines match /${pattern}/ (${lines.length} lines searched).`;
  return `${count} matching line${count === 1 ? '' : 's'}${out.length < count ? ` (showing ${out.length})` : ''}:\n${out.join('\n')}`;
}
