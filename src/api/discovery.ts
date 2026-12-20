import { ModelInfo } from '../types';
import { Endpoint, requestHeaders } from './endpoint';
import { ApiError, describeErrorBody, errorMessage } from './errors';
import { fetchWithRetry, linkedAbort, RetryInfo } from './http';

export interface DiscoveryResult {
  models: ModelInfo[];
  warnings: string[];
}

/**
 * Lists the chat models a server offers and finds out how much context each one has.
 *
 * Sources, in order of preference:
 *  - LM Studio native REST API (`/api/v1/models`, falling back to `/api/v0/models`): the context length the
 *    model is *loaded* with, plus its maximum.
 *  - Fields in the OpenAI-style `/v1/models` list that various servers add
 *    (`context_length`, `max_model_len`, `context_window`, `max_context_length`, `meta.n_ctx_train`, ...).
 *  - llama.cpp's `/props` endpoint (`n_ctx`).
 */
export interface DiscoveryOptions {
  signal?: AbortSignal;
  /** Attempts for the model list request (default 3): connection drops and timeouts are retried. */
  attempts?: number;
  onRetry?: (info: RetryInfo) => void;
}

export async function discoverModels(ep: Endpoint, options: DiscoveryOptions | AbortSignal = {}): Promise<DiscoveryResult> {
  const opts: DiscoveryOptions = isAbortSignal(options) ? { signal: options } : options;
  const signal = opts.signal;
  const warnings: string[] = [];
  const byId = new Map<string, ModelInfo>();
  let listError: unknown;

  try {
    const json = await getJson(`${ep.apiBase}/models`, ep, { ...opts, timeoutMs: 10_000 });
    for (const m of parseOpenAiModelList(json)) byId.set(m.id, m);
  } catch (e) {
    if (signal?.aborted) throw e;
    // Nothing answers at that address: the other endpoints would only fail the same way, more slowly.
    if (!(e instanceof ApiError)) throw e;
    listError = e;
  }

  if (ep.kind === 'lmstudio') {
    const native = await fetchLmStudioModels(ep, { ...opts, attempts: 2 }, warnings);
    if (native) mergeLmStudioModels(byId, native);
  } else if (byId.size > 0 && ![...byId.values()].some((m) => m.loadedContext || m.maxContext)) {
    const nCtx = await fetchLlamaCppContext(ep, signal);
    if (nCtx) {
      for (const m of byId.values()) {
        m.loadedContext = nCtx;
        m.source = 'llama.cpp /props (n_ctx)';
      }
    }
  }

  if (byId.size === 0 && listError) throw listError;
  const openAiHost = /(^|\.)openai\.com$/i.test(hostOf(ep.apiBase));
  const models = [...byId.values()]
    .filter((m) => !isNonChatModel(m) && !(openAiHost && isOpenAiNonChatModel(m.id)))
    .sort((a, b) => Number(!!b.loaded) - Number(!!a.loaded) || a.id.localeCompare(b.id));
  return { models, warnings };
}

function isAbortSignal(v: unknown): v is AbortSignal {
  return typeof AbortSignal !== 'undefined' && v instanceof AbortSignal;
}

async function getJson(url: string, ep: Endpoint, opts: DiscoveryOptions & { timeoutMs: number }): Promise<any> {
  const res = await fetchWithRetry(url, { headers: requestHeaders(ep) }, {
    attempts: opts.attempts ?? 3,
    timeoutMs: opts.timeoutMs,
    signal: opts.signal,
    onRetry: opts.onRetry,
  });
  // The timeout above covers the headers; a stalled body gets its own limit.
  const link = linkedAbort(opts.signal, opts.timeoutMs);
  let text: string;
  try {
    text = await Promise.race([
      res.text(),
      new Promise<never>((_, reject) => link.signal.addEventListener('abort', () => reject(link.signal.reason), { once: true })),
    ]);
  } finally {
    link.dispose();
  }
  if (!res.ok) throw new ApiError(describeErrorBody(res.status, text), res.status, text);
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError(`Expected JSON from ${url}, got: ${text.slice(0, 200)}`);
  }
}

function num(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return Math.floor(v);
  if (typeof v === 'string' && /^\d+$/.test(v)) {
    const n = parseInt(v, 10);
    return n > 0 ? n : undefined;
  }
  return undefined;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

/** Parses an OpenAI-style model list, picking up context fields that different servers add. */
export function parseOpenAiModelList(json: any): ModelInfo[] {
  const arr: any[] = Array.isArray(json)
    ? json
    : Array.isArray(json?.data)
      ? json.data
      : Array.isArray(json?.models)
        ? json.models
        : [];
  const out: ModelInfo[] = [];
  for (const m of arr) {
    const id = str(m?.id) ?? str(m?.key) ?? str(m?.name) ?? str(m?.model);
    if (!id) continue;
    const info: ModelInfo = { id };
    const runtime =
      num(m.loaded_context_length) ??
      num(m.max_model_len) ??
      num(m.context_window) ??
      num(m.context_length) ??
      num(m.top_provider?.context_length) ??
      num(m.max_input_tokens);
    const max = num(m.max_context_length) ?? num(m.meta?.n_ctx_train);
    if (runtime) {
      info.loadedContext = runtime;
      info.source = 'reported by the server in /models';
    }
    if (max) info.maxContext = max;
    if (typeof m.state === 'string') info.loaded = m.state === 'loaded';
    const type = str(m.type);
    if (type) info.type = type;
    const price = priceFromListing(m);
    if (price) info.price = price;
    out.push(info);
  }
  return out;
}

/** A price per token (number or numeric string, as OpenRouter sends it); undefined when missing or invalid. */
function perToken(v: unknown): number | undefined {
  const n = typeof v === 'string' && v.trim() ? Number(v) : typeof v === 'number' ? v : NaN;
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/**
 * Prices some providers publish in their model list, converted to USD per million tokens:
 * OpenRouter ("pricing": {"prompt", "completion", "input_cache_read"} per token) and LiteLLM-style gateways
 * ("input_cost_per_token", "output_cost_per_token", "cache_read_input_token_cost"). Negative or missing
 * values (OpenRouter uses -1 for "varies") mean no price.
 */
export function priceFromListing(m: any): ModelInfo['price'] | undefined {
  const sources: Array<[unknown, unknown, unknown]> = [
    [m?.pricing?.prompt, m?.pricing?.completion, m?.pricing?.input_cache_read],
    [m?.input_cost_per_token, m?.output_cost_per_token, m?.cache_read_input_token_cost],
    [m?.model_info?.input_cost_per_token, m?.model_info?.output_cost_per_token, m?.model_info?.cache_read_input_token_cost],
  ];
  for (const [inRaw, outRaw, cachedRaw] of sources) {
    const input = perToken(inRaw);
    const output = perToken(outRaw);
    if (input === undefined || output === undefined) continue;
    const cached = perToken(cachedRaw);
    const perMillion = (x: number) => Math.round(x * 1_000_000 * 1e6) / 1e6;
    return { input: perMillion(input), output: perMillion(output), cachedInput: cached === undefined ? undefined : perMillion(cached) };
  }
  return undefined;
}

export interface LmStudioModel {
  key: string;
  ids: string[];
  loaded: boolean;
  loadedContext?: number;
  maxContext?: number;
  type?: string;
  toolUse?: boolean;
  vision?: boolean;
}

/** LM Studio 0.4+ REST API: GET /api/v1/models. */
export function parseLmStudioV1(json: any): LmStudioModel[] {
  const out: LmStudioModel[] = [];
  for (const m of Array.isArray(json?.models) ? json.models : []) {
    const key = str(m?.key) ?? str(m?.id);
    if (!key) continue;
    const instances: any[] = Array.isArray(m.loaded_instances) ? m.loaded_instances : [];
    const contexts = instances.map((i) => num(i?.config?.context_length)).filter((n): n is number => !!n);
    const ids = [key, ...instances.map((i) => str(i?.id)).filter((s): s is string => !!s)];
    out.push({
      key,
      ids,
      loaded: instances.length > 0,
      loadedContext: contexts.length ? Math.min(...contexts) : undefined,
      maxContext: num(m.max_context_length),
      type: str(m.type),
      toolUse: typeof m.capabilities?.trained_for_tool_use === 'boolean' ? m.capabilities.trained_for_tool_use : undefined,
      vision: typeof m.capabilities?.vision === 'boolean' ? m.capabilities.vision : undefined,
    });
  }
  return out;
}

/** LM Studio 0.3.x REST API: GET /api/v0/models. */
export function parseLmStudioV0(json: any): LmStudioModel[] {
  const out: LmStudioModel[] = [];
  for (const m of Array.isArray(json?.data) ? json.data : []) {
    const key = str(m?.id);
    if (!key) continue;
    out.push({
      key,
      ids: [key],
      loaded: m.state === 'loaded',
      loadedContext: num(m.loaded_context_length) ?? num(m.context_length),
      maxContext: num(m.max_context_length),
      type: str(m.type),
      vision: str(m.type) === 'vlm' ? true : undefined,
    });
  }
  return out;
}

async function fetchLmStudioModels(ep: Endpoint, opts: DiscoveryOptions, warnings: string[]): Promise<LmStudioModel[] | undefined> {
  const signal = opts.signal;
  try {
    const json = await getJson(`${ep.root}/api/v1/models`, ep, { ...opts, timeoutMs: 8000 });
    if (Array.isArray(json?.models)) return parseLmStudioV1(json);
  } catch (e) {
    if (signal?.aborted) throw e;
  }
  try {
    const json = await getJson(`${ep.root}/api/v0/models`, ep, { ...opts, timeoutMs: 8000 });
    if (Array.isArray(json?.data)) return parseLmStudioV0(json);
  } catch (e) {
    if (signal?.aborted) throw e;
    warnings.push(`Could not read LM Studio model details (${errorMessage(e)}). The context length will be estimated.`);
  }
  return undefined;
}

export function mergeLmStudioModels(byId: Map<string, ModelInfo>, native: LmStudioModel[]): void {
  const lower = new Map<string, ModelInfo>();
  for (const m of byId.values()) lower.set(m.id.toLowerCase(), m);

  for (const n of native) {
    const matches = n.ids.map((id) => lower.get(id.toLowerCase())).filter((m): m is ModelInfo => !!m);
    if (n.type && /embed/i.test(n.type)) {
      for (const m of matches) byId.delete(m.id);
      continue;
    }
    // Models missing from /v1/models can only be used if they are loaded (JIT loading may be disabled).
    if (matches.length === 0 && n.loaded) {
      const m: ModelInfo = { id: n.key };
      byId.set(m.id, m);
      matches.push(m);
    }
    for (const m of matches) {
      m.loaded = n.loaded;
      m.type = n.type ?? m.type;
      if (n.toolUse !== undefined) m.toolUse = n.toolUse;
      if (n.vision !== undefined) m.vision = n.vision;
      if (n.maxContext) m.maxContext = n.maxContext;
      if (n.loaded && n.loadedContext) {
        m.loadedContext = n.loadedContext;
        m.source = 'LM Studio (loaded context length)';
      } else {
        m.loadedContext = undefined;
        m.source = n.maxContext ? 'LM Studio (model maximum)' : undefined;
      }
    }
  }
}

async function fetchLlamaCppContext(ep: Endpoint, signal?: AbortSignal): Promise<number | undefined> {
  try {
    const json = await getJson(`${ep.root}/props`, ep, { signal, attempts: 1, timeoutMs: 3000 });
    return num(json?.default_generation_settings?.n_ctx) ?? num(json?.n_ctx);
  } catch (e) {
    if (signal?.aborted) throw e;
    return undefined;
  }
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

/** OpenAI lists image, audio, realtime and other models that do not work with chat completions and tools. */
export function isOpenAiNonChatModel(id: string): boolean {
  return /realtime|audio|tts|transcribe|whisper|dall-e|image|sora|embedding|moderation|davinci|babbage|computer-use|search/i.test(id);
}

function isNonChatModel(m: ModelInfo): boolean {
  if (m.type && /embed/i.test(m.type)) return true;
  return /(^|[-_/.])(text-)?embed|whisper|(^|[-_/])tts|dall-e|moderation|transcribe|davinci-002|babbage-002/i.test(m.id);
}
