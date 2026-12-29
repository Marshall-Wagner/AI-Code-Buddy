import { ProviderKind } from '../types';
import { isUnavailableMessage, networkErrorCode } from './http';

export class ApiError extends Error {
  constructor(message: string, readonly status?: number, readonly body?: string) {
    super(message);
    this.name = 'ApiError';
  }
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message || err.name;
  return String(err);
}

/** Extracts a readable message from an error response body (OpenAI, LM Studio, llama.cpp, vLLM, ...). */
export function describeErrorBody(status: number | undefined, body: string): string {
  let msg = body.trim();
  try {
    const json = JSON.parse(body);
    msg = messageFromErrorJson(json) ?? msg;
  } catch {
    // not JSON
  }
  if (msg.length > 1500) msg = `${msg.slice(0, 1500)}…`;
  const prefix = status ? `HTTP ${status}` : 'Server error';
  return msg ? `${prefix}: ${msg}` : prefix;
}

export function messageFromErrorJson(json: unknown): string | undefined {
  if (!json || typeof json !== 'object') return typeof json === 'string' ? json : undefined;
  const j = json as Record<string, unknown>;
  const e = j.error ?? j;
  if (typeof e === 'string') return e;
  if (e && typeof e === 'object') {
    const m = (e as Record<string, unknown>).message;
    if (typeof m === 'string') return m;
  }
  if (typeof j.message === 'string') return j.message;
  if (typeof j.detail === 'string') return j.detail;
  return undefined;
}

function fullErrorText(err: unknown): string {
  if (err instanceof ApiError) return `${err.message}\n${err.body ?? ''}`;
  return errorMessage(err);
}

const OVERFLOW_PATTERNS: RegExp[] = [
  /context[_ ]length[_ ]exceeded/i,
  /maximum context length/i,
  /exceeds? (?:the )?(?:available |maximum |model'?s? )?context/i,
  /exceed_context_size/i,
  /context (?:length|window|size)[\s\S]{0,80}(?:exceed|overflow|not enough|too small|insufficient)/i,
  /context length of only/i,
  /greater than the context length/i,
  /tokens to keep from the initial prompt/i,
  /when context the overflows/i,
  /too many tokens/i,
  /prompt is too long/i,
  /input (?:is )?too long/i,
  /(?:prompt|input|request)[\s\S]{0,20}exceeds?[\s\S]{0,30}(?:max(?:imum)?[\s\S]{0,10}(?:length|tokens|context)|context window|token limit)/i,
  /reduce the length of the (?:messages|prompt|input)/i,
];

/** True when the server rejected the request because the prompt did not fit in the context window. */
export function isContextOverflowError(err: unknown): boolean {
  const text = fullErrorText(err);
  return OVERFLOW_PATTERNS.some((p) => p.test(text));
}

const LIMIT_PATTERNS: RegExp[] = [
  /maximum context length is (\d[\d,]*)/i,
  /context length of only (\d[\d,]*)/i,
  /"n_ctx"\s*:\s*(\d+)/i,
  /n_ctx(?:_slot)?\s*[=:]\s*(\d+)/i,
  /context (?:length|window|size) (?:is|of) (\d[\d,]*)/i,
  /context (?:length|window|size) \((\d[\d,]*)\)/i,
  /limit (?:is|of) (\d[\d,]*) tokens/i,
];

/** Pulls the real context limit out of an overflow error message, if the server mentioned it. */
export function extractContextLimit(err: unknown): number | undefined {
  const text = fullErrorText(err);
  for (const p of LIMIT_PATTERNS) {
    const m = p.exec(text);
    if (m) {
      const n = parseInt(m[1].replace(/,/g, ''), 10);
      if (n >= 256 && n <= 20_000_000) return n;
    }
  }
  return undefined;
}

/** True when the server or model refused the `tools` parameter. */
export function isToolsUnsupportedError(err: unknown): boolean {
  const text = fullErrorText(err);
  return (
    /(tools?|function[_ ]call(?:ing|s)?)[\s\S]{0,60}(not supported|unsupported|does not support|is not enabled)/i.test(text) ||
    /(does not support|unrecognized[\s\S]{0,30}argument[\s\S]{0,20})[\s\S]{0,20}tools?/i.test(text) ||
    /tool choice requires/i.test(text)
  );
}

/** True for localhost / 127.x / ::1 URLs (the server runs on this computer). */
export function isLocalUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
    return host === 'localhost' || host === '::1' || /^127\./.test(host);
  } catch {
    return false;
  }
}

/** True for private-network addresses (another computer on the LAN). */
export function isLanUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/.test(host) || /\.(local|lan|home|internal)$/i.test(host) || !host.includes('.');
  } catch {
    return false;
  }
}

/**
 * A warning when an API key would travel unencrypted across the internet (OWASP A04, cryptographic failures):
 * an http:// address of a server that is not on this computer or the local network. Tailscale and other
 * 100.64.0.0/10 addresses count as the local network (that traffic is encrypted on its own).
 */
export function plainHttpKeyWarning(baseUrl: string, hasKey: boolean): string | undefined {
  if (!hasKey) return undefined;
  let u: URL;
  try {
    u = new URL(baseUrl.trim());
  } catch {
    return undefined;
  }
  if (u.protocol !== 'http:') return undefined;
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const cgnat = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host);
  const privateV6 = /^(f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):/.test(host);
  if (isLocalUrl(u.href) || isLanUrl(u.href) || cgnat || privateV6) return undefined;
  return `This address uses http:// over the internet, so the API key and everything sent to the server travel unencrypted. Use https:// if the server supports it.`;
}

/** Turns low-level errors into actionable messages for the UI. */
export function friendlyError(err: unknown, where?: { kind: ProviderKind; baseUrl: string }): string {
  const code = networkErrorCode(err);
  const url = where?.baseUrl || 'the server';
  const local = where ? isLocalUrl(url) : true;
  const lan = where ? !local && isLanUrl(url) : false;
  const lmStudio = where?.kind === 'lmstudio';
  const name = (err as Error | undefined)?.name;
  const logHint = lmStudio ? " Check LM Studio's log (Developer tab)." : " Check the server's log.";
  if (name === 'IdleTimeoutError') {
    return `Nothing came from ${url} for ${Math.round(((err as { timeoutMs?: number }).timeoutMs ?? 0) / 60_000)} minutes, so the request was given up. The server may be stuck.${logHint}`;
  }
  if (name === 'IncompleteReplyError') {
    return `The connection to ${url} closed in the middle of the reply, also when asked again.${local ? '' : ' If a proxy or tunnel is in between, check its time limits.'}${logHint}`;
  }
  if (err instanceof ApiError && err.status && [502, 504, 520, 521, 522, 523, 524].includes(err.status) && !local) {
    return (
      `${err.message.split('\n', 1)[0]}\nThe proxy or tunnel in front of the server could not reach it or gave up waiting for the reply, also when asked again. ` +
      'If it gives up after a fixed time, raise that time limit (for example proxy_read_timeout in nginx), or connect to the server directly on your network.'
    );
  }
  if (err instanceof ApiError && isUnavailableMessage(`${err.message}\n${err.body ?? ''}`)) {
    return lmStudio || /shutting down|engine protocol/i.test(err.message)
      ? `${err.message.split('\n', 1)[0]}\nLM Studio stopped or reloaded the model while it was answering, and it was still not available when asked again. ` +
          'That happens when the model is unloaded (after being idle, when another window or app loads a different model, or when its settings change). Load the model again in LM Studio and send the message again.'
      : `${err.message.split('\n', 1)[0]}\nThe server was busy or still loading the model, also when asked again. Wait a moment and send the message again.`;
  }
  const loadFailed = err instanceof ApiError ? /failed to load model\s*"?([^"\n]+?)"?(?:\.\s|\.?$|\s+error)/i.exec(`${err.message}\n${err.body ?? ''}`) : null;
  if (loadFailed) {
    const aborted = /startup was aborted|aborted/i.test(`${(err as ApiError).message}\n${(err as ApiError).body ?? ''}`);
    return (
      `${(err as ApiError).message.split('\n', 1)[0]}\n` +
      `LM Studio could not load ${loadFailed[1].trim()}, the model chosen for this chat. ` +
      (aborted
        ? 'An aborted start usually means there was not enough free memory for it (another model is still loaded), or LM Studio stopped the load. '
        : 'It may not fit into the free memory, or the model files may be damaged or not supported by this LM Studio version. ') +
      'Every message asks LM Studio for the model chosen in the model list above the chat: to use another one, pick it there. ' +
      `Or unload other models in LM Studio and send the message again.${logHint}`
    );
  }
  if (code === 'ECONNREFUSED') {
    if (lmStudio && local) {
      return `Cannot connect to ${url} (connection refused). Start the server in LM Studio (Developer tab → Start Server) and check the port. If LM Studio runs on another computer, use that computer's IP address instead of localhost.`;
    }
    if (lmStudio) {
      return `Cannot connect to ${url} (connection refused). On the computer running LM Studio: start the server (Developer tab → Start Server), turn on "Serve on Local Network", and check the port.`;
    }
    return `Cannot connect to ${url} (connection refused). Check that the server is running and the base URL is correct.`;
  }
  if (code && /^(ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|UND_ERR_CONNECT_TIMEOUT)$/.test(code) && (lan || lmStudio) && !local) {
    return `Cannot reach ${url} (${code}). Check that the other computer is on and not asleep, that its IP address has not changed, that LM Studio's "Serve on Local Network" is on, and that its firewall allows incoming connections on this port.`;
  }
  if (code && /^(ENOTFOUND|EAI_AGAIN|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|UND_ERR_\w+)$/.test(code)) {
    return `Cannot reach ${url} (${code}). Check the base URL and your network connection.`;
  }
  if (err instanceof ApiError) {
    if (err.status === 401 || err.status === 403) {
      return `${err.message}\nThe server rejected the API key. Check the key in the connection settings.`;
    }
    if (err.status === 404) {
      return `${err.message}\nCheck the base URL (OpenAI-compatible servers usually expect it to end in /v1) and the selected model.`;
    }
  }
  if (err instanceof TypeError && /fetch failed/i.test(err.message)) {
    return `Could not reach ${url}: ${errorMessage((err as { cause?: unknown }).cause ?? err)}`;
  }
  return errorMessage(err);
}
