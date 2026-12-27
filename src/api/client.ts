import { ChatMessage, TokenUsage, ToolCall, ToolDefinition } from '../types';
import { Endpoint, requestHeaders } from './endpoint';
import { ApiError, describeErrorBody, messageFromErrorJson } from './errors';
import {
  describeNetworkError,
  isLocalhost,
  isRetryableStatus,
  isTransientNetworkError,
  isUnavailableMessage,
  preferLoopback,
  retryAfterMs,
  RetryInfo,
  rewriteLocalhost,
  sleep,
} from './http';
import { splitReasoning, ThinkTagParser } from './thinkParser';
import { ConnectTimeoutError, IncompleteReplyError, postRequest } from './transport';

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  tools?: ToolDefinition[];
  maxTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
  onText?: (delta: string) => void;
  onReasoning?: (delta: string) => void;
  /** Each piece of a tool call the model writes (its name and arguments), as it arrives. */
  onToolCallDelta?: (delta: string) => void;
  /** Asked again after a failure before any of the reply arrived (nothing to undo). */
  onRetry?: (info: RetryInfo) => void;
  /** The reply broke off after part of it arrived and is asked for again: what was shown of it is void. */
  onRestart?: (info: RetryInfo) => void;
  /**
   * Every few seconds while none of the reply has arrived yet (the server may be busy with other requests,
   * reading a long prompt or loading the model), with the time waited so far.
   */
  onWaiting?: (ms: number) => void;
}

export interface ChatClientOptions {
  sendReasoning?: boolean;
  /** Tries in all, for failures the server may get over (default 6: waits of about 1, 2, 4, 8 and 16 seconds). */
  attempts?: number;
  /** The first wait before asking again; each next one doubles (tests use short ones). */
  retryDelayMs?: number;
  connectTimeoutMs?: number;
  idleTimeoutMs?: number;
  /** How often onWaiting is called (default every 5 seconds). */
  waitingIntervalMs?: number;
}

/** A reply that broke off is asked for again at most this many times (it costs the whole reply again). */
const MAX_RESTARTS = 2;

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
  private readonly options: ChatClientOptions;

  constructor(
    readonly endpoint: Endpoint,
    options: ChatClientOptions = {},
  ) {
    this.sendReasoning = !!options.sendReasoning;
    this.options = options;
  }

  /** Whether assistant reasoning is sent back as `reasoning_content` (so callers should keep it in history). */
  get sendsReasoning(): boolean {
    return this.sendReasoning;
  }

  /**
   * Sends a chat request and reads the streamed reply. There is no time limit once connected: a model may
   * load, a long prompt may take minutes to read, and the request may wait behind others (several windows,
   * or several users of one LM Studio). What is asked again, with growing waits:
   * - connection failures (refused, reset, closed, not opened in time);
   * - busy or failing servers and proxies (429, 500, 502, 503, 504, 520-524), "model loading" answers;
   * - a reply that breaks off: the connection closes, or LM Studio stops the model mid-reply ("server is
   *   shutting down"). What arrived of it is void (onRestart), and this happens at most twice.
   */
  async chat(req: ChatRequest): Promise<ChatResult> {
    const attempts = Math.max(1, this.options.attempts ?? 6);
    const baseDelay = this.options.retryDelayMs ?? 1000;
    const url = `${this.endpoint.apiBase}/chat/completions`;
    let target = rewriteLocalhost(url);
    let failures = 0;
    let restarts = 0;
    let fixes = 0;
    for (;;) {
      if (req.signal?.aborted) throw req.signal.reason ?? new Error('Aborted');
      const started = Date.now();
      let progress = false;
      const waiting = req.onWaiting
        ? setInterval(() => {
            if (!progress) req.onWaiting!(Date.now() - started);
          }, this.options.waitingIntervalMs ?? 5_000)
        : undefined;
      let failure: { error: unknown; note: string; delayMs?: number; broke: boolean } | undefined;
      try {
        const res = await postRequest(target, {
          headers: requestHeaders(this.endpoint),
          body: JSON.stringify(this.buildBody(req)),
          signal: req.signal,
          connectTimeoutMs: this.options.connectTimeoutMs,
          idleTimeoutMs: this.options.idleTimeoutMs,
        });
        if (target !== url && isLocalhost(url)) preferLoopback();
        if (res.status < 200 || res.status >= 300) {
          const body = await res.text().catch(() => '');
          if ((res.status === 400 || res.status === 422) && fixes < 3 && this.adjustParameters(body, req)) {
            fixes++;
            continue;
          }
          const err = new ApiError(describeErrorBody(res.status, body), res.status, body);
          if (!isRetryableStatus(res.status) && !isUnavailableMessage(body)) throw err;
          failure = { error: err, note: shortError(err.message), delayMs: retryAfterMs(res.headers['retry-after']), broke: false };
        } else if (String(res.headers['content-type'] ?? '').includes('application/json')) {
          return parseCompletion(JSON.parse(await res.text()), req);
        } else {
          return await readStream(res.body, req, () => (progress = true));
        }
      } catch (e) {
        if (req.signal?.aborted) throw e;
        if (!isRetryable(e)) throw e;
        failure = { error: e, note: e instanceof ApiError || isOwnError(e) ? shortError((e as Error).message) : describeNetworkError(e), broke: progress };
      } finally {
        if (waiting) clearInterval(waiting);
      }

      failures++;
      if (failure.broke) restarts++;
      if (failures >= attempts || restarts > MAX_RESTARTS) throw failure.error;
      let delayMs = failure.delayMs ?? backoff(baseDelay, failures);
      let note = failure.note;
      // localhost may point at IPv6 while the server listens on IPv4 only (Windows): try 127.0.0.1 at once.
      if (!failure.broke && isLocalhost(target) && isTransientNetworkError(failure.error) && !(failure.error instanceof ConnectTimeoutError)) {
        target = rewriteLocalhost(target, true);
        delayMs = 0;
        note += '; trying 127.0.0.1 instead of localhost';
      }
      const info: RetryInfo = { attempt: failures, attempts, error: note, delayMs, url };
      if (failure.broke) req.onRestart?.(info);
      else req.onRetry?.(info);
      if (delayMs) await sleep(delayMs, req.signal);
    }
  }

  /** Adapts to servers that reject a request parameter; true when something changed and the request can be sent again. */
  private adjustParameters(body: string, req: ChatRequest): boolean {
    if (this.sendStreamOptions && /stream_options|include_usage/i.test(body)) {
      this.sendStreamOptions = false;
      return true;
    }
    if (req.maxTokens && this.maxTokensParam === 'max_tokens' && /max_completion_tokens/i.test(body)) {
      this.maxTokensParam = 'max_completion_tokens';
      return true;
    }
    // DeepSeek / Z.ai: "reasoning_content must be passed back" when tools are used.
    if (!this.sendReasoning && /reasoning_content/i.test(body) && req.messages.some((m) => m.role === 'assistant')) {
      this.sendReasoning = true;
      return true;
    }
    return false;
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

/** Failures the server may get over: network trouble, and server errors that mean "not now". */
function isRetryable(e: unknown): boolean {
  if (e instanceof ApiError) return (e.status !== undefined && isRetryableStatus(e.status)) || isUnavailableMessage(`${e.message}\n${e.body ?? ''}`);
  // Nothing at all for half an hour: something hangs; asking again would only wait as long.
  if ((e as { code?: unknown })?.code === 'EIDLE') return false;
  return isTransientNetworkError(e);
}

/** This transport's own errors say what happened in plain words (no error code needed). */
function isOwnError(e: unknown): boolean {
  return e instanceof IncompleteReplyError || e instanceof ConnectTimeoutError;
}

/** About 1, 2, 4, 8, 16 seconds (a little random, so several windows do not ask again all at once), at most 20. */
function backoff(baseMs: number, failures: number): number {
  return Math.min(20_000, Math.round(baseMs * 2 ** (failures - 1) * (0.8 + Math.random() * 0.4)));
}

function shortError(message: string): string {
  const line = message.split('\n', 1)[0].trim();
  return line.length > 200 ? `${line.slice(0, 199)}…` : line;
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

/** Reads a streamed reply (server-sent events). `onProgress` is called once the reply itself starts arriving. */
async function readStream(body: AsyncIterable<Uint8Array>, req: ChatRequest, onProgress: () => void): Promise<ChatResult> {
  let content = '';
  let reasoning = '';
  let usage: TokenUsage | undefined;
  let finishReason: string | undefined;
  const calls = new Map<number, ToolCallAccumulator>();
  const think = new ThinkTagParser(
    (t) => {
      content += t;
      onProgress();
      req.onText?.(t);
    },
    (t) => {
      reasoning += t;
      onProgress();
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
      onProgress();
      req.onReasoning?.(r);
    }
    if (typeof delta.content === 'string' && delta.content) think.push(delta.content);
    if (Array.isArray(delta.tool_calls)) {
      if (delta.tool_calls.length) onProgress();
      for (const tc of delta.tool_calls) {
        accumulateToolCall(calls, tc);
        const piece = `${typeof tc?.function?.name === 'string' ? tc.function.name : ''}${typeof tc?.function?.arguments === 'string' ? tc.function.arguments : ''}`;
        if (piece) req.onToolCallDelta?.(piece);
      }
    }
  };

  const decoder = new TextDecoder();
  let buffer = '';
  const iterator = body[Symbol.asyncIterator]();
  try {
    while (!done) {
      const { value, done: streamDone } = await iterator.next();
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
    // Done early ([DONE] before the end of the body, or an error): the connection is closed.
    await iterator.return?.().catch(() => undefined);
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
