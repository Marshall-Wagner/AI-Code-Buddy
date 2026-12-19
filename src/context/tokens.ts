import { ChatMessage, ToolDefinition } from '../types';

/** Per-message overhead for role markers and chat-template tokens. */
export const MESSAGE_OVERHEAD = 4;

/**
 * Fast tokenizer-free estimate. ASCII text (English, code) averages ~3.5 characters per token on
 * Llama/Qwen/GPT tokenizers; other scripts use far fewer characters per token. The estimate is
 * calibrated against the real `usage` numbers the server returns (see TokenCalibration).
 */
export function estimateTextTokens(text: string | null | undefined): number {
  if (!text) return 0;
  let ascii = 0;
  let other = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) < 128) ascii++;
    else other++;
  }
  return Math.ceil(ascii / 3.5 + other / 1.5);
}

/**
 * Rough cost of one image. Vision encoders differ a lot (OpenAI: 85-1105 tokens per tile set,
 * Qwen-VL/Gemma: ~250-1300); calibration against the server's usage corrects it over time.
 */
export const IMAGE_TOKENS = 1000;

export function estimateMessageTokens(m: ChatMessage): number {
  let n = MESSAGE_OVERHEAD + estimateTextTokens(m.content);
  if (m.role === 'user' && m.images?.length) n += m.images.length * IMAGE_TOKENS;
  if (m.role === 'assistant' && m.reasoning) n += estimateTextTokens(m.reasoning);
  if (m.role === 'assistant' && m.tool_calls) {
    for (const tc of m.tool_calls) {
      n += 10 + estimateTextTokens(tc.function.name) + estimateTextTokens(tc.function.arguments);
    }
  }
  return n;
}

export function estimateMessagesTokens(messages: readonly ChatMessage[]): number {
  let n = 0;
  for (const m of messages) n += estimateMessageTokens(m);
  return n;
}

export function estimateToolsTokens(tools?: readonly ToolDefinition[]): number {
  return tools?.length ? estimateTextTokens(JSON.stringify(tools)) + 10 * tools.length : 0;
}

/**
 * Learns how far the character-based estimate is off for the current model by comparing it with the
 * prompt_tokens the server reports, and scales future estimates accordingly.
 */
export class TokenCalibration {
  ratio = 1;
  samples = 0;

  constructor(state?: { ratio?: number; samples?: number }) {
    if (state && typeof state.ratio === 'number' && Number.isFinite(state.ratio)) {
      this.ratio = clamp(state.ratio, 0.4, 3);
      this.samples = typeof state.samples === 'number' ? state.samples : 1;
    }
  }

  observe(estimated: number, actual: number): void {
    if (estimated < 50 || !(actual > 0)) return;
    const r = clamp(actual / estimated, 0.4, 3);
    this.ratio = this.samples === 0 ? r : this.ratio * 0.6 + r * 0.4;
    this.samples++;
  }

  apply(n: number): number {
    return Math.ceil(n * this.ratio);
  }

  reset(): void {
    this.ratio = 1;
    this.samples = 0;
  }

  toJSON(): { ratio: number; samples: number } {
    return { ratio: this.ratio, samples: this.samples };
  }
}

export function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k`;
  return String(Math.round(n));
}
