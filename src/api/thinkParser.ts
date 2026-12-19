/**
 * Routes streamed text inside <think>...</think> to a separate "reasoning" channel.
 * Handles tags that are split across stream chunks.
 */
export class ThinkTagParser {
  private inThink = false;
  private pending = '';

  constructor(
    private readonly onText: (s: string) => void,
    private readonly onThink: (s: string) => void,
  ) {}

  push(chunk: string): void {
    let s = this.pending + chunk;
    this.pending = '';
    while (s.length > 0) {
      const tag = this.inThink ? '</think>' : '<think>';
      const i = s.indexOf(tag);
      if (i >= 0) {
        this.emit(s.slice(0, i));
        s = s.slice(i + tag.length);
        this.inThink = !this.inThink;
        continue;
      }
      const keep = partialSuffixLength(s, tag);
      this.emit(s.slice(0, s.length - keep));
      this.pending = s.slice(s.length - keep);
      break;
    }
  }

  flush(): void {
    if (this.pending) {
      const p = this.pending;
      this.pending = '';
      this.emit(p);
    }
  }

  private emit(s: string): void {
    if (!s) return;
    (this.inThink ? this.onThink : this.onText)(s);
  }
}

/** Length of the longest suffix of `s` that is a proper prefix of `tag`. */
function partialSuffixLength(s: string, tag: string): number {
  const max = Math.min(s.length, tag.length - 1);
  for (let n = max; n > 0; n--) {
    if (tag.startsWith(s.slice(s.length - n))) return n;
  }
  return 0;
}

/**
 * Splits a final answer into reasoning and visible content. Also handles a dangling `</think>`
 * (chat templates that put the opening tag in the prompt) and an unterminated `<think>`.
 */
export function splitReasoning(content: string): { content: string; reasoning: string } {
  const reasoning: string[] = [];
  let text = content.replace(/<think>([\s\S]*?)<\/think>/g, (_m, r: string) => {
    reasoning.push(r);
    return '';
  });
  const close = text.indexOf('</think>');
  if (close >= 0) {
    reasoning.unshift(text.slice(0, close));
    text = text.slice(close + '</think>'.length);
  }
  const open = text.indexOf('<think>');
  if (open >= 0) {
    reasoning.push(text.slice(open + '<think>'.length));
    text = text.slice(0, open);
  }
  return {
    content: text.trim(),
    reasoning: reasoning
      .map((r) => r.trim())
      .filter(Boolean)
      .join('\n\n'),
  };
}
