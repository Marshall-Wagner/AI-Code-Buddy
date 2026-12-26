import * as http from 'http';
import * as https from 'https';
import type { Socket } from 'net';

/**
 * POST requests for chat completions over Node's own http/https instead of fetch(). fetch() (undici) gives up
 * when a response sends nothing for 5 minutes (UND_ERR_BODY_TIMEOUT), and a request that waits in LM Studio's
 * queue behind other requests, or a long prompt being read, easily takes that long. Here only the connection
 * itself has a short time limit; after that the request may wait as long as the server needs. TCP keep-alive
 * notices a server that went away, and a very long silence still ends the request.
 */

export interface PostOptions {
  headers: Record<string, string>;
  body: string;
  signal?: AbortSignal;
  /** The connection must be open within this time. */
  connectTimeoutMs?: number;
  /** Gives up when nothing at all arrives for this long. */
  idleTimeoutMs?: number;
}

export interface PostResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  /** The body, chunk by chunk. Ends with an error when the connection closes before the reply is complete. */
  body: AsyncIterable<Buffer>;
  /** The whole body as text (for error replies; at most 1 MB). */
  text(): Promise<string>;
  /** Closes the connection. */
  cancel(): void;
}

export const DEFAULT_CONNECT_TIMEOUT_MS = 30_000;
export const DEFAULT_IDLE_TIMEOUT_MS = 30 * 60_000;

/** The connection could not be opened in time (the computer is off or asleep, a firewall drops it). */
export class ConnectTimeoutError extends Error {
  readonly code = 'ETIMEDOUT';
  constructor(readonly timeoutMs: number) {
    super(`Could not connect within ${Math.round(timeoutMs / 1000)}s`);
    this.name = 'ConnectTimeoutError';
  }
}

/** Nothing arrived for a very long time: the request is given up. */
export class IdleTimeoutError extends Error {
  readonly code = 'EIDLE';
  constructor(readonly timeoutMs: number) {
    super(`Nothing arrived from the server for ${Math.round(timeoutMs / 60_000)} minutes`);
    this.name = 'IdleTimeoutError';
  }
}

/** The connection closed before the reply was complete. */
export class IncompleteReplyError extends Error {
  readonly code = 'ECONNRESET';
  constructor() {
    super('The connection closed in the middle of the reply');
    this.name = 'IncompleteReplyError';
  }
}

// A fresh connection for every request: a connection kept open between requests may have been closed by the
// server or a proxy meanwhile, and the next request on it fails.
const httpAgent = new http.Agent({ keepAlive: false });
const httpsAgent = new https.Agent({ keepAlive: false });

export function postRequest(url: string, o: PostOptions): Promise<PostResponse> {
  const u = new URL(url);
  const secure = u.protocol === 'https:';
  const connectTimeoutMs = o.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
  const idleTimeoutMs = o.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    if (o.signal?.aborted) return reject(o.signal.reason ?? abortError());
    const body = Buffer.from(o.body, 'utf8');
    const req = (secure ? https : http).request(u, {
      method: 'POST',
      agent: secure ? httpsAgent : httpAgent,
      headers: { ...o.headers, 'Content-Length': String(body.length) },
    });
    let settled = false;
    const fail = (e: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(connectTimer);
      release();
      reject(e);
    };
    const connectTimer = setTimeout(() => req.destroy(new ConnectTimeoutError(connectTimeoutMs)), connectTimeoutMs);
    const onAbort = () => req.destroy(o.signal?.reason instanceof Error ? o.signal.reason : abortError());
    o.signal?.addEventListener('abort', onAbort, { once: true });
    /** The request is over: the caller's signal no longer needs watching. */
    const release = () => o.signal?.removeEventListener('abort', onAbort);

    req.on('socket', (socket: Socket) => {
      socket.setKeepAlive(true, 15_000);
      const connected = () => clearTimeout(connectTimer);
      if (!socket.connecting) connected();
      else socket.once(secure ? 'secureConnect' : 'connect', connected);
    });
    // Any silence this long, before or during the reply.
    req.setTimeout(idleTimeoutMs, () => req.destroy(new IdleTimeoutError(idleTimeoutMs)));
    req.on('error', (e) => fail(e));
    req.on('response', (res) => {
      if (settled) return;
      settled = true;
      clearTimeout(connectTimer);
      const stream = readBody(res, req, o.signal, release);
      resolve({
        status: res.statusCode ?? 0,
        headers: res.headers,
        body: stream,
        text: async () => {
          const parts: Buffer[] = [];
          let size = 0;
          for await (const chunk of stream) {
            if (size < 1_000_000) parts.push(chunk);
            size += chunk.length;
          }
          return Buffer.concat(parts).toString('utf8');
        },
        cancel: () => {
          release();
          req.destroy();
        },
      });
    });
    req.end(body);
  });
}

/** The response body; a connection that closes before the end of the reply is an error. */
async function* readBody(res: http.IncomingMessage, req: http.ClientRequest, signal: AbortSignal | undefined, release: () => void): AsyncGenerator<Buffer> {
  let finished = false;
  try {
    try {
      for await (const chunk of res) yield chunk as Buffer;
      finished = true;
    } catch (e) {
      if (signal?.aborted) throw signal.reason ?? e;
      // Node reports a connection closed mid-reply as "aborted"; the reason given to destroy() is clearer.
      throw (req as { errored?: Error }).errored ?? (e instanceof Error && /aborted/i.test(e.message) ? new IncompleteReplyError() : e);
    }
    if (signal?.aborted) throw signal.reason ?? abortError();
    if (!res.complete) throw (req as { errored?: Error }).errored ?? new IncompleteReplyError();
  } finally {
    release();
    // The reader stopped early (the reply was complete before the body ended, or it failed): close the connection.
    if (!finished) req.destroy();
  }
}

function abortError(): Error {
  const e = new Error('The request was cancelled');
  e.name = 'AbortError';
  return e;
}
