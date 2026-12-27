/**
 * How fast a model writes its reply, for the "tokens/s" next to the cursor while the reply streams in.
 *
 * The server only counts the tokens at the end, so they are counted along the way: LM Studio, llama.cpp
 * and most servers send one token per piece, so the pieces are counted; a server that sends bigger
 * pieces (several tokens each) is measured by the length of the text instead.
 */
export class SpeedMeter {
  private first = 0;
  private last = 0;
  private pieces = 0;
  private chars = 0;
  /** The text length estimate of the tokens (as estimateTextTokens counts them). */
  private estimate = 0;

  add(delta: string, now = Date.now()): void {
    if (!delta) return;
    if (!this.pieces) this.first = now;
    this.last = now;
    this.pieces++;
    this.chars += delta.length;
    for (let i = 0; i < delta.length; i++) this.estimate += delta.charCodeAt(i) < 128 ? 1 / 3.5 : 1 / 1.5;
  }

  /** Something of the reply has arrived. */
  get started(): boolean {
    return this.pieces > 0;
  }

  /** The tokens written so far. */
  tokens(): number {
    if (!this.pieces) return 0;
    // About one token per piece (up to ~8 characters on average): the pieces are the tokens.
    return this.chars / this.pieces <= 8 ? this.pieces : Math.max(this.pieces, Math.round(this.estimate));
  }

  /**
   * Tokens per second since the first one arrived (the time to read the prompt does not count), or
   * undefined until there is enough to tell (half a second and a few tokens).
   */
  perSecond(): number | undefined {
    const seconds = (this.last - this.first) / 1000;
    const tokens = this.tokens();
    if (seconds < 0.5 || tokens < 4) return undefined;
    // The first token marks the start: the others came in the time measured.
    return (tokens - 1) / seconds;
  }
}
