import { ChatMessage, TokenUsage, ToolCall, ToolDefinition } from '../types';
import { Endpoint, requestHeaders } from './endpoint';
import { ApiError, describeErrorBody, messageFromErrorJson } from './errors';
import { fetchWithRetry, RetryInfo } from './http';
import { splitReasoning, ThinkTagParser } from './thinkParser';

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  tools?: ToolDefinition[];
  maxTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
  onText?: (delta: string) => void;
  onReasoning?: (delta: string) => void;
  onRetry?: (info: RetryInfo) => void;
}

export interface ChatResult {
  content: string;
  reasoning: string;
  toolCalls: ToolCall[];
  usage?: TokenUsage;
  finishReason?: string;
}

interface ToolCallAccumulator {
  index: number;
  id: string;
  name: string;
  args: string;
}

/**
 * Minimal client for OpenAI-compatible /chat/completions (LM Studio, OpenAI, vLLM, llama.cpp, Ollama, OpenRouter, ...).
 * Always streams; adapts automatically to servers that reject `stream_options` or require `max_completion_tokens`.
 */
export class ChatClient {
  private sendStreamOptions = true;
  private maxTokensParam: 'max_tokens' | 'max_completion_tokens' = 'max_tokens';
  private sendReasoning: boolean;

  constructor(
    readonly endpoint: Endpoint,
    options: { sendReasoning?: boolean } = {},
  ) {
    this.sendReasoning = !!options.sendReasoning;
  }

  /** Whether assistant reasoning is sent back as `reasoning_content` (so callers should keep it in history). */
  get sendsReasoning(): boolean {
    return this.sendReasoning;
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    for (let attempt = 0; attempt < 3; attempt++) {
      // No timeout: loading a model or reading a long prompt can take minutes. Connection failures before
      // any response are retried; once the stream has started nothing is sent again.
      const res = await fetchWithRetry(
        `${this.endpoint.apiBase}/chat/completions`,
        { method: 'POST', headers: requestHeaders(this.endpoint), body: JSON.stringify(this.buildBody(req)) },
        { attempts: 3, baseDelayMs: 1000, signal: req.signal, onRetry: req.onRetry },
      );
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        if (res.status === 400 || res.status === 422) {
          if (this.sendStreamOptions && /stream_options|include_usage/i.test(body)) {
            this.sendStreamOptions = false;
            continue;
          }
          if (req.maxTokens && this.maxTokensParam === 'max_tokens' && /max_completion_tokens/i.test(body)) {
            this.maxTokensParam = 'max_completion_tokens';
            continue;
          }
          // DeepSeek / Z.ai: "reasoning_content must be passed back" when tools are used.
          if (!this.sendReasoning && /reasoning_content/i.test(body) && req.messages.some((m) => m.role === 'assistant')) {
            this.sendReasoning = true;
            continue;
          }
        }
        throw new ApiError(describeErrorBody(res.status, body), res.status, body);
      }
      const contentType = res.headers.get('content-type') ?? '';
      if (contentType.includes('application/json')) {
        return parseCompletion(await res.json(), req);
      }
      return readStream(res, req);
    }
    throw new ApiError('The server rejected the request parameters.');
  }

  private buildBody(req: ChatRequest): Record<string, unknown> {
    const body: Record<string, unknown> = {
      model: req.model,
      messages: toWireMessages(req.messages, { sendReasoning: this.sendReasoning }),
      stream: true,
    };
    if (this.sendStreamOptions) body.stream_options = { include_usage: true };
    if (req.tools?.length) body.tools = req.tools;
    if (req.maxTokens && req.maxTokens > 0) body[this.maxTokensParam] = Math.floor(req.maxTokens);
    if (typeof req.temperature === 'number') body.temperature = req.temperature;
    return body;
  }
}

/**
 * Converts internal messages to the OpenAI wire format: images become `image_url` content parts, and the
 * assistant's reasoning is sent as `reasoning_content` only when the server needs it (strict servers such
 * as OpenAI reject unknown message fields).
 */
export function toWireMessages(messages: ChatMessage[], options: { sendReasoning?: boolean } = {}): unknown[] {
  return messages.map((m) => {
    if (m.role === 'assistant') {
      const out: Record<string, unknown> = { role: 'assistant', content: m.content };
      if (m.tool_calls?.length) out.tool_calls = m.tool_calls;
      if (options.sendReasoning) out.reasoning_content = m.reasoning ?? '';
      return out;
    }
    if (m.role !== 'user') return m;
    if (!m.images?.length) return { role: 'user', content: m.content };
    const parts: unknown[] = [];
    if (m.content) parts.push({ type: 'text', text: m.content });
    for (const img of m.images) parts.push({ type: 'image_url', image_url: { url: img.dataUrl } });
    return { role: 'user', content: parts };
  });
}

async function readStream(res: Response, req: ChatRequest): Promise<ChatResult> {
  if (!res.body) throw new ApiError('The server returned an empty response.');
  let content = '';
  let reasoning = '';
  let usage: TokenUsage | undefined;
  let finishReason: string | undefined;
  const calls = new Map<number, ToolCallAccumulator>();
  const think = new ThinkTagParser(
    (t) => {
      content += t;
      req.onText?.(t);
    },
    (t) => {
      reasoning += t;
      req.onReasoning?.(t);
    },
  );

  let done = false;
  const handleData = (data: string) => {
    if (data === '[DONE]') {
      done = true;
      return;
    }
    let json: any;
    try {
      json = JSON.parse(data);
    } catch {
      return; // keep-alive or partial garbage
    }
    if (json?.error) {
      const msg = messageFromErrorJson(json) ?? JSON.stringify(json.error);
      throw new ApiError(`Server error: ${msg}`, undefined, data);
    }
    const u = toUsage(json?.usage);
    if (u) usage = u;
    const choice = json?.choices?.[0];
    if (!choice) return;
    if (choice.finish_reason) finishReason = choice.finish_reason;
    const delta = choice.delta ?? choice.message ?? {};
    const r = delta.reasoning_content ?? delta.reasoning;
    if (typeof r === 'string' && r) {
      reasoning += r;
      req.onReasoning?.(r);
    }
    if (typeof delta.content === 'string' && delta.content) think.push(delta.content);
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) accumulateToolCall(calls, tc);
    }
  };

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (!done) {
      const { value, done: streamDone } = await reader.read();
      if (streamDone) break;
      buffer += decoder.decode(value, { stream: true });
      let nl: number;
      while (!done && (nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line.startsWith('data:')) handleData(line.slice(5).trim());
      }
    }
    buffer += decoder.decode();
    const rest = buffer.trim();
    if (!done && rest.startsWith('data:')) handleData(rest.slice(5).trim());
  } finally {
    reader.cancel().catch(() => undefined);
  }
  think.flush();
  return { content, reasoning, toolCalls: finalizeToolCalls(calls), usage, finishReason };
}

function parseCompletion(json: any, req: ChatRequest): ChatResult {
  if (json?.error) throw new ApiError(`Server error: ${messageFromErrorJson(json) ?? 'unknown error'}`);
  const choice = json?.choices?.[0];
  const msg = choice?.message ?? {};
  const split = splitReasoning(typeof msg.content === 'string' ? msg.content : '');
  const rawReasoning = msg.reasoning_content ?? msg.reasoning;
  const reasoning = [typeof rawReasoning === 'string' ? rawReasoning : '', split.reasoning].filter(Boolean).join('\n\n');
  if (reasoning) req.onReasoning?.(reasoning);
  if (split.content) req.onText?.(split.content);
  const calls = new Map<number, ToolCallAccumulator>();
  if (Array.isArray(msg.tool_calls)) {
    msg.tool_calls.forEach((tc: any, i: number) => accumulateToolCall(calls, { ...tc, index: i }));
  }
  return {
    content: split.content,
    reasoning,
    toolCalls: finalizeToolCalls(calls),
    usage: toUsage(json?.usage),
    finishReason: choice?.finish_reason ?? undefined,
  };
}

function accumulateToolCall(calls: Map<number, ToolCallAccumulator>, tc: any): void {
  if (!tc || typeof tc !== 'object') return;
  let index: number;
  if (typeof tc.index === 'number') {
    index = tc.index;
  } else if (typeof tc.id === 'string' && tc.id) {
    const existing = [...calls.values()].find((c) => c.id === tc.id);
    index = existing ? existing.index : calls.size;
  } else {
    index = Math.max(0, calls.size - 1);
  }
  let acc = calls.get(index);
  if (!acc) {
    acc = { index, id: '', name: '', args: '' };
    calls.set(index, acc);
  }
  if (typeof tc.id === 'string' && tc.id) acc.id = tc.id;
  const fn = tc.function ?? {};
  if (typeof fn.name === 'string' && fn.name) {
    // Most servers send the name once; some repeat it in every chunk, a few stream it in pieces.
    if (!acc.name) acc.name = fn.name;
    else if (fn.name !== acc.name) acc.name += fn.name;
  }
  if (typeof fn.arguments === 'string') acc.args += fn.arguments;
  else if (fn.arguments && typeof fn.arguments === 'object') acc.args = JSON.stringify(fn.arguments);
}

let callCounter = 0;
function finalizeToolCalls(calls: Map<number, ToolCallAccumulator>): ToolCall[] {
  return [...calls.values()]
    .sort((a, b) => a.index - b.index)
    .filter((c) => c.name)
    .map((c) => ({
      id: c.id || `call_${Date.now().toString(36)}_${(callCounter++).toString(36)}`,
      type: 'function' as const,
      function: { name: c.name.trim(), arguments: c.args.trim() || '{}' },
    }));
}

/** A usage report in the OpenAI format and its variants (exported for tests). */
export function toUsage(u: any): TokenUsage | undefined {
  if (!u || typeof u !== 'object') return undefined;
  const prompt = Number(u.prompt_tokens ?? u.input_tokens ?? 0);
  const completion = Number(u.completion_tokens ?? u.output_tokens ?? 0);
  if (!Number.isFinite(prompt) || prompt <= 0) return undefined;
  const total = Number(u.total_tokens ?? prompt + completion);
  // Cached prompt tokens: OpenAI (prompt_tokens_details.cached_tokens), DeepSeek (prompt_cache_hit_tokens).
  const cached = Number(u.prompt_tokens_details?.cached_tokens ?? u.prompt_cache_hit_tokens ?? u.cache_read_input_tokens ?? 0);
  const cost = typeof u.cost === 'number' && Number.isFinite(u.cost) && u.cost >= 0 ? u.cost : undefined;
  const usage: TokenUsage = { promptTokens: prompt, completionTokens: Number.isFinite(completion) ? completion : 0, totalTokens: total };
  if (Number.isFinite(cached) && cached > 0) usage.cachedTokens = Math.min(cached, prompt);
  if (cost !== undefined) usage.cost = cost;
  return usage;
}
