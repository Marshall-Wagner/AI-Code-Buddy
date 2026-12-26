/** Combines an optional caller signal with a timeout. Call dispose() when the request is finished. */
export function linkedAbort(signal: AbortSignal | undefined, timeoutMs?: number): { signal: AbortSignal; dispose: () => void; timedOut: () => boolean } {
  const ctrl = new AbortController();
  let timedOut = false;
  const onAbort = () => ctrl.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) ctrl.abort(signal.reason);
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = timeoutMs
    ? setTimeout(() => {
        timedOut = true;
        ctrl.abort(new TimeoutError(timeoutMs));
      }, timeoutMs)
    : undefined;
  return {
    signal: ctrl.signal,
    dispose: () => {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    },
    timedOut: () => timedOut,
  };
}

export class TimeoutError extends Error {
  readonly code = 'ETIMEDOUT';
  constructor(readonly timeoutMs: number) {
    super(`No response within ${Math.round(timeoutMs / 1000)}s`);
    this.name = 'TimeoutError';
  }
}

const TRANSIENT_CODES = new Set([
  'ECONNRESET', 'ECONNREFUSED', 'ECONNABORTED', 'EPIPE', 'ETIMEDOUT', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH',
  'ENETDOWN', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_CLOSED',
]);

/** Error code from a fetch failure (undici puts it on `cause`, sometimes inside an AggregateError). */
export function networkErrorCode(err: unknown): string | undefined {
  const e = err as { code?: unknown; cause?: { code?: unknown; errors?: Array<{ code?: unknown }> } } | undefined;
  const code = e?.cause?.code ?? e?.cause?.errors?.[0]?.code ?? e?.code;
  return typeof code === 'string' ? code : undefined;
}

/** Network-level failures that may succeed on a retry (connection reset/refused, socket closed, timeouts). */
export function isTransientNetworkError(err: unknown): boolean {
  const code = networkErrorCode(err);
  if (code && TRANSIENT_CODES.has(code)) return true;
  const msg = `${(err as Error)?.message ?? ''} ${(err as { cause?: Error })?.cause?.message ?? ''}`;
  return /other side closed|socket hang up|fetch failed|terminated/i.test(msg);
}

/** Set once `localhost` failed but 127.0.0.1 worked (IPv6/IPv4 mix-ups on Windows): later requests go straight to 127.0.0.1. */
let preferLoopbackIp = false;

export function rewriteLocalhost(url: string, force = preferLoopbackIp): string {
  if (!force) return url;
  const m = /^(https?:\/\/)localhost(?=[:/]|$)/i.exec(url);
  return m ? `${m[1]}127.0.0.1${url.slice(m[0].length)}` : url;
}

/** Remembers that 127.0.0.1 works where localhost did not (see rewriteLocalhost). */
export function preferLoopback(): void {
  preferLoopbackIp = true;
}

export function isLocalhost(url: string): boolean {
  return /^https?:\/\/localhost(?=[:/]|$)/i.test(url);
}

/**
 * HTTP statuses worth asking again for: a time-out or rate limit, the server failing or busy (503 while a model
 * loads), and a proxy or tunnel in front of it that could not reach it or gave up waiting (502, 504, 520-524).
 */
export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504 || (status >= 520 && status <= 524) || status === 529;
}

/**
 * Server messages that mean "not now" rather than "never": LM Studio unloading or reloading the model during a
 * reply ("server is shutting down"), a model still loading, a busy or overloaded server.
 */
export function isUnavailableMessage(text: string): boolean {
  return /server is shutting down|unavailable_error|model (?:is )?(?:not (?:yet )?loaded|unloaded|(?:still |currently )?loading|being loaded)|(?:was|has been) unloaded|no (?:free |available )?slots?(?: available)?|server (?:is )?(?:busy|overloaded)|\boverloaded\b|temporarily unavailable|try again later/i.test(
    text,
  );
}

/** How long a Retry-After header asks to wait (seconds or a date), at most a minute. */
export function retryAfterMs(value: string | string[] | undefined | null): number | undefined {
  const v = Array.isArray(value) ? value[0] : value;
  if (!v) return undefined;
  const seconds = Number(v);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(v) - Date.now();
  return Number.isFinite(ms) && ms >= 0 ? Math.min(ms, 60_000) : undefined;
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new Error('Aborted'));
    const onAbort = () => {
      clearTimeout(t);
      reject(signal?.reason ?? new Error('Aborted'));
    };
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface RetryInfo {
  attempt: number;
  attempts: number;
  error: string;
  delayMs: number;
  url: string;
}

export interface RetryOptions {
  attempts?: number;
  /** Per-attempt timeout, only until the response headers arrive. */
  timeoutMs?: number;
  /** The caller's signal: aborting it stops at once, without retries. */
  signal?: AbortSignal;
  /** Delay before the second attempt; later attempts wait longer. */
  baseDelayMs?: number;
  onRetry?: (info: RetryInfo) => void;
}

/**
 * fetch() that retries failures before a response arrives (reset or closed sockets, refused connections,
 * timeouts) and 502/503/504 responses. A failing `localhost` is retried as 127.0.0.1.
 * Only for requests that are safe to send again: GETs, and chat requests that got no response.
 */
export async function fetchWithRetry(url: string, init: RequestInit, opts: RetryOptions = {}): Promise<Response> {
  const attempts = Math.max(1, opts.attempts ?? 3);
  const baseDelay = opts.baseDelayMs ?? 700;
  let target = rewriteLocalhost(url);
  for (let attempt = 1; ; attempt++) {
    const link = linkedAbort(opts.signal, opts.timeoutMs);
    let res: Response | undefined;
    let error: unknown;
    try {
      res = await fetch(target, { ...init, signal: link.signal });
    } catch (e) {
      error = link.timedOut() ? new TimeoutError(opts.timeoutMs ?? 0) : e;
    } finally {
      link.dispose();
    }
    if (opts.signal?.aborted) throw error ?? opts.signal.reason;
    if (res) {
      const busy = res.status === 502 || res.status === 503 || res.status === 504;
      if (!busy || attempt >= attempts) {
        if (!busy && target !== url && isLocalhost(url)) preferLoopbackIp = true;
        return res;
      }
      await res.body?.cancel().catch(() => undefined);
    } else if (attempt >= attempts || !isTransientNetworkError(error)) {
      throw error;
    }

    let delayMs = baseDelay * attempt * attempt;
    let note = res ? `HTTP ${res.status}` : describeNetworkError(error);
    if (!res && isLocalhost(target) && !(error instanceof TimeoutError)) {
      target = rewriteLocalhost(target, true);
      delayMs = 0;
      note += '; trying 127.0.0.1 instead of localhost';
    }
    opts.onRetry?.({ attempt, attempts, error: note, delayMs, url });
    if (delayMs) await sleep(delayMs, opts.signal);
  }
}

export function describeNetworkError(err: unknown): string {
  const code = networkErrorCode(err);
  const cause = (err as { cause?: Error })?.cause?.message;
  const msg = (err as Error)?.message ?? String(err);
  const detail = cause && cause !== msg ? `${msg}: ${cause}` : msg;
  return code && !detail.includes(code) ? `${code} (${detail})` : detail;
}
