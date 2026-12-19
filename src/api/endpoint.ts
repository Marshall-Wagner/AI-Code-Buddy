import { ProviderKind } from '../types';

export interface Endpoint {
  kind: ProviderKind;
  /** OpenAI-compatible API base, e.g. http://localhost:1234/v1 (chat: `${apiBase}/chat/completions`). */
  apiBase: string;
  /** Server root without the /v1 suffix, used for native endpoints (LM Studio /api/v1, llama.cpp /props). */
  root: string;
  apiKey?: string;
}

/**
 * Normalises a user-entered base URL.
 * - LM Studio: accepts http://host:1234, http://host:1234/v1 or .../api/v0 and always talks to /v1 for chat.
 * - OpenAI-compatible: the URL is used as the API base; a bare host gets /v1 appended.
 */
export function resolveEndpoint(kind: ProviderKind, baseUrl: string | undefined, apiKey?: string): Endpoint {
  let url = (baseUrl ?? '').trim();
  if (!url && kind === 'lmstudio') url = 'http://localhost:1234/v1';
  if (!url) throw new Error('The base URL is empty. Enter the server address in the connection settings.');
  if (!/^https?:\/\//i.test(url)) url = `http://${url}`;
  url = url.replace(/\/+$/, '');
  // Users sometimes paste a full endpoint URL.
  url = url.replace(/\/(chat\/completions|completions|models)$/i, '');

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Invalid base URL: ${baseUrl}`);
  }
  const key = apiKey?.trim() || undefined;

  if (kind === 'lmstudio') {
    const root = url.replace(/\/(api\/v\d+|v\d+)$/i, '');
    return { kind, root, apiBase: `${root}/v1`, apiKey: key };
  }
  const apiBase = parsed.pathname === '/' ? `${url}/v1` : url;
  const root = apiBase.replace(/\/v\d+$/i, '');
  return { kind, root, apiBase, apiKey: key };
}

export function requestHeaders(ep: Endpoint): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (ep.apiKey) headers.Authorization = `Bearer ${ep.apiKey}`;
  return headers;
}
