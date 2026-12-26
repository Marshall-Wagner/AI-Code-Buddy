/**
 * Connection robustness: retries after dropped connections, busy servers and timeouts, failing fast when
 * nothing answers, localhost → 127.0.0.1, and error messages for a server on another computer.
 */
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import * as http from 'node:http';
import { AddressInfo } from 'node:net';
import { ChatClient } from '../api/client';
import { discoverModels } from '../api/discovery';
import { resolveEndpoint } from '../api/endpoint';
import { ApiError, friendlyError, isLanUrl, isLocalUrl } from '../api/errors';
import {
  fetchWithRetry,
  isRetryableStatus,
  isTransientNetworkError,
  isUnavailableMessage,
  networkErrorCode,
  retryAfterMs,
  RetryInfo,
  rewriteLocalhost,
  TimeoutError,
} from '../api/http';

/**
 * What the server does with the next requests, in order; afterwards it answers normally.
 * - hold: answers after 1.2 s without sending anything before (a request waiting in the server's queue)
 * - slowbody: sends the headers at once, the reply only after 1.2 s (a long prompt being read)
 * - break: sends part of the reply, then the connection closes
 * - shutdown: sends part of the reply, then LM Studio's "server is shutting down" error (the model was unloaded)
 * - fail500 / ratelimit / gateway: HTTP 500, 429 (Retry-After: 0), 524 (a tunnel that gave up)
 * - silent: sends the headers, then nothing
 */
type Behaviour = 'drop' | 'busy' | 'stall' | 'ok' | 'hold' | 'slowbody' | 'break' | 'shutdown' | 'fail500' | 'ratelimit' | 'gateway' | 'silent';
/** Requests that have arrived but not been answered yet (to see that several wait at once). */
let waitingNow = 0;
let mostWaiting = 0;
let plan: Behaviour[] = [];
let hits: string[] = [];
let server: http.Server;
let port = 0;
let base = '';

before(async () => {
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      hits.push(`${req.method} ${req.url}`);
      const step = plan.shift() ?? 'ok';
      if (step === 'drop') return void req.socket.destroy(); // like a server closing a kept-alive socket
      if (step === 'stall') return undefined; // never answers
      if (step === 'busy') {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'Model is loading' } }));
      }
      const chunk = (c: unknown) => `data: ${JSON.stringify(c)}\n\n`;
      const reply = (text: string) => {
        res.write(chunk({ choices: [{ delta: { content: text } }] }));
        res.write(chunk({ choices: [{ delta: {}, finish_reason: 'stop' }] }));
        res.end('data: [DONE]\n\n');
      };
      if (step === 'hold') {
        waitingNow++;
        mostWaiting = Math.max(mostWaiting, waitingNow);
        const n = hits.length;
        return void setTimeout(() => {
          waitingNow--;
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          reply(`Answer ${n}.`);
        }, 1200);
      }
      if (step === 'slowbody') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        return void setTimeout(() => reply('After a long prompt.'), 1200);
      }
      if (step === 'break' || step === 'shutdown') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(chunk({ choices: [{ delta: { content: 'Half of a rep' } }] }));
        if (step === 'break') return void setTimeout(() => req.socket.destroy(), 50);
        const message = 'Engine protocol predict stream returned an error: {"code":503,"message":"server is shutting down","type":"unavailable_error"}';
        return res.end(chunk({ error: { message } }));
      }
      if (step === 'fail500') {
        res.writeHead(500, { 'Content-Type': 'text/html' });
        return res.end('<!DOCTYPE html>\n<title>Error</title>\n<pre>Internal Server Error</pre>');
      }
      if (step === 'ratelimit') {
        res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '0' });
        return res.end(JSON.stringify({ error: { message: 'Too many requests' } }));
      }
      if (step === 'gateway') {
        res.writeHead(524, { 'Content-Type': 'text/plain' });
        return res.end('A timeout occurred');
      }
      if (step === 'silent') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        return undefined;
      }
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ object: 'list', data: [{ id: 'qwen/qwen3-8b', object: 'model' }] }));
      }
      if (req.url === '/v1/chat/completions') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Hello again.' } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
        return res.end('data: [DONE]\n\n');
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'not found' }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
  base = `http://127.0.0.1:${port}`;
});

after(() => {
  server.closeAllConnections();
  server.close();
});

beforeEach(() => {
  plan = [];
  hits = [];
  waitingNow = 0;
  mostWaiting = 0;
});

/** A port with nothing listening on it. */
async function closedPort(): Promise<number> {
  const s = http.createServer();
  await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve));
  const p = (s.address() as AddressInfo).port;
  await new Promise<void>((resolve) => s.close(() => resolve()));
  return p;
}

test('a dropped connection is retried', async () => {
  plan = ['drop'];
  const retries: RetryInfo[] = [];
  const res = await fetchWithRetry(`${base}/v1/models`, {}, { baseDelayMs: 10, onRetry: (i) => retries.push(i) });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).data[0].id, 'qwen/qwen3-8b');
  assert.equal(hits.length, 2);
  assert.equal(retries.length, 1);
  assert.equal(retries[0].attempt, 1);
});

test('503 while a model loads is retried, and the last answer is returned when it stays busy', async () => {
  plan = ['busy'];
  const res = await fetchWithRetry(`${base}/v1/models`, {}, { baseDelayMs: 10 });
  assert.equal(res.status, 200);

  plan = ['busy', 'busy', 'busy'];
  const busy = await fetchWithRetry(`${base}/v1/models`, {}, { baseDelayMs: 10, attempts: 2 });
  assert.equal(busy.status, 503);
  plan = [];
});

test('a server that does not answer times out and is asked again', async () => {
  plan = ['stall'];
  const retries: RetryInfo[] = [];
  const res = await fetchWithRetry(`${base}/v1/models`, {}, { timeoutMs: 300, baseDelayMs: 10, onRetry: (i) => retries.push(i) });
  assert.equal(res.status, 200);
  assert.match(retries[0].error, /No response within/);

  plan = ['stall', 'stall'];
  await assert.rejects(
    fetchWithRetry(`${base}/v1/models`, {}, { timeoutMs: 200, baseDelayMs: 10, attempts: 2 }),
    (e: unknown) => e instanceof TimeoutError && networkErrorCode(e) === 'ETIMEDOUT',
  );
});

test('gives up after the last attempt with the network error, and stops at once when cancelled', async () => {
  const dead = await closedPort();
  const retries: RetryInfo[] = [];
  await assert.rejects(
    fetchWithRetry(`http://127.0.0.1:${dead}/v1/models`, {}, { attempts: 2, baseDelayMs: 10, onRetry: (i) => retries.push(i) }),
    (e: unknown) => networkErrorCode(e) === 'ECONNREFUSED' && isTransientNetworkError(e),
  );
  assert.equal(retries.length, 1);

  const ctrl = new AbortController();
  const started = Date.now();
  const pending = fetchWithRetry(`http://127.0.0.1:${dead}/v1/models`, {}, { attempts: 5, baseDelayMs: 5000, signal: ctrl.signal });
  setTimeout(() => ctrl.abort(new Error('stopped')), 100);
  await assert.rejects(pending, /stopped/);
  assert.ok(Date.now() - started < 3000);
});

test('model discovery survives a dropped connection and fails fast when nothing answers', async () => {
  plan = ['drop'];
  const result = await discoverModels(resolveEndpoint('openai', `${base}/v1`));
  assert.deepEqual(result.models.map((m) => m.id), ['qwen/qwen3-8b']);

  const dead = await closedPort();
  const retries: RetryInfo[] = [];
  await assert.rejects(
    discoverModels(resolveEndpoint('lmstudio', `http://127.0.0.1:${dead}/v1`), { attempts: 2, onRetry: (i) => retries.push(i) }),
    (e: unknown) => networkErrorCode(e) === 'ECONNREFUSED',
  );
  // Only the model list was tried: no LM Studio REST endpoints after the server was found unreachable.
  assert.equal(retries.length, 1);
  assert.match(retries[0].url, /\/v1\/models$/);
});

test('a chat request whose connection dropped before any answer is sent again', async () => {
  plan = ['drop'];
  const retries: RetryInfo[] = [];
  const client = new ChatClient(resolveEndpoint('openai', `${base}/v1`));
  const r = await client.chat({ model: 'qwen/qwen3-8b', messages: [{ role: 'user', content: 'hi' }], onRetry: (i) => retries.push(i) });
  assert.equal(r.content, 'Hello again.');
  assert.equal(retries.length, 1);
  assert.deepEqual(hits, ['POST /v1/chat/completions', 'POST /v1/chat/completions']);
});

/** A client with short waits, as the tests need. */
function quickClient(extra: Record<string, unknown> = {}): ChatClient {
  return new ChatClient(resolveEndpoint('lmstudio', `${base}/v1`), { retryDelayMs: 10, waitingIntervalMs: 200, ...extra });
}

const hi = { model: 'qwen/qwen3-8b', messages: [{ role: 'user' as const, content: 'hi' }] };

test('chat: a reply that waits in the server\'s queue, or behind a long prompt, is waited for and reported as waiting', async () => {
  plan = ['hold'];
  const waits: number[] = [];
  const r = await quickClient().chat({ ...hi, onWaiting: (ms) => waits.push(ms) });
  assert.match(r.content, /^Answer \d+\.$/);
  assert.ok(waits.length >= 3, `waiting reported ${waits.length} times`);
  assert.ok(waits.every((ms, i) => i === 0 || ms > waits[i - 1]), 'with the time waited so far');

  plan = ['slowbody'];
  const waited: number[] = [];
  const r2 = await quickClient().chat({ ...hi, onWaiting: (ms) => waited.push(ms) });
  assert.equal(r2.content, 'After a long prompt.');
  assert.ok(waited.length >= 3, 'headers alone are not the reply');
  assert.equal(hits.length, 2, 'nothing asked twice');
});

test('chat: several requests at once all wait their turn (several windows, or several users of one LM Studio)', async () => {
  plan = ['hold', 'hold', 'hold', 'hold'];
  const client = quickClient();
  const results = await Promise.all([1, 2, 3, 4].map(() => client.chat(hi)));
  assert.equal(mostWaiting, 4, 'all four waited at the same time');
  assert.equal(new Set(results.map((r) => r.content)).size, 4);
  assert.equal(hits.length, 4, 'none was given up and sent again');
});

test('chat: a reply that breaks off (connection closed, or the model unloaded mid-reply) is asked for again, and what arrived of it is dropped', async () => {
  for (const step of ['break', 'shutdown'] as const) {
    plan = [step];
    hits = [];
    const restarts: RetryInfo[] = [];
    const retries: RetryInfo[] = [];
    let shown = '';
    const r = await quickClient().chat({
      ...hi,
      onText: (d) => (shown += d),
      onRestart: (i) => {
        restarts.push(i);
        shown = '';
      },
      onRetry: (i) => retries.push(i),
    });
    assert.equal(r.content, 'Hello again.', `${step}: only the new reply`);
    assert.equal(shown, 'Hello again.');
    assert.equal(restarts.length, 1, step);
    assert.equal(retries.length, 0, step);
    assert.match(restarts[0].error, step === 'break' ? /closed in the middle of the reply/ : /server is shutting down/);
    assert.equal(hits.length, 2);
  }
});

test('chat: HTTP 500, 429 (with Retry-After) and a tunnel\'s 524 are asked again; a reply that keeps breaking off gives up after two restarts', async () => {
  plan = ['fail500', 'ratelimit', 'gateway'];
  const retries: RetryInfo[] = [];
  const r = await quickClient().chat({ ...hi, onRetry: (i) => retries.push(i) });
  assert.equal(r.content, 'Hello again.');
  assert.deepEqual(
    retries.map((i) => i.error.split(':')[0]),
    ['HTTP 500', 'HTTP 429', 'HTTP 524'],
  );
  assert.equal(retries[1].delayMs, 0, 'Retry-After: 0 is followed');

  plan = ['break', 'break', 'break', 'break'];
  const restarts: RetryInfo[] = [];
  const err = await quickClient()
    .chat({ ...hi, onRestart: (i) => restarts.push(i) })
    .catch((e) => e);
  assert.equal(restarts.length, 2);
  assert.equal(err.name, 'IncompleteReplyError');
  assert.match(friendlyError(err, { kind: 'lmstudio', baseUrl: 'https://lm.example.com/v1' }), /closed in the middle of the reply[\s\S]*proxy or tunnel[\s\S]*Developer tab/);
  plan = [];
});

test('chat: errors that are not about the connection are not asked again; a server silent for too long is given up', async () => {
  // The model unloaded and not coming back: asked again a few times, then a message that says what happened.
  plan = ['shutdown', 'shutdown', 'shutdown'];
  const err = await quickClient({ attempts: 3 }).chat(hi).catch((e) => e);
  const msg = friendlyError(err, { kind: 'lmstudio', baseUrl: `${base}/v1` });
  assert.match(msg, /server is shutting down/);
  assert.match(msg, /stopped or reloaded the model/);

  plan = ['silent'];
  const silent = await quickClient({ idleTimeoutMs: 400 }).chat(hi).catch((e) => e);
  assert.equal(silent.name, 'IdleTimeoutError');
  assert.equal(hits.filter((h) => h.includes('chat')).length, 4, 'not asked again after a long silence');
  assert.match(friendlyError(silent, { kind: 'lmstudio', baseUrl: `${base}/v1` }), /^Nothing came from .* for 0 minutes/);

  const gateway = friendlyError(new ApiError('HTTP 524: A timeout occurred', 524), { kind: 'lmstudio', baseUrl: 'https://lm.example.com/v1' });
  assert.match(gateway, /proxy or tunnel[\s\S]*proxy_read_timeout/);
});

test('which failures are asked again', () => {
  for (const s of [408, 429, 500, 502, 503, 504, 520, 524, 529]) assert.ok(isRetryableStatus(s), String(s));
  for (const s of [400, 401, 403, 404, 413, 422]) assert.ok(!isRetryableStatus(s), String(s));
  assert.ok(isUnavailableMessage('Engine protocol predict stream returned an error: {"code":503,"message":"server is shutting down"}'));
  assert.ok(isUnavailableMessage('Model is loading, please wait'));
  assert.ok(isUnavailableMessage('model was unloaded'));
  assert.ok(isUnavailableMessage('The server is overloaded'));
  assert.ok(!isUnavailableMessage('Model crashed'));
  assert.ok(!isUnavailableMessage('No models loaded. Please load a model in the developer page.'));
  assert.equal(retryAfterMs('2'), 2000);
  assert.equal(retryAfterMs('600'), 60_000, 'at most a minute');
  assert.equal(retryAfterMs(undefined), undefined);
});

test('localhost works for a server that listens on 127.0.0.1 only', async () => {
  const res = await fetchWithRetry(`http://localhost:${port}/v1/models`, {}, { baseDelayMs: 10 });
  assert.equal(res.status, 200);
  assert.equal(rewriteLocalhost('http://localhost:1234/v1', true), 'http://127.0.0.1:1234/v1');
  assert.equal(rewriteLocalhost('http://localhost/v1', true), 'http://127.0.0.1/v1');
  assert.equal(rewriteLocalhost('http://localhostname:1234/v1', true), 'http://localhostname:1234/v1');
  assert.equal(rewriteLocalhost('http://192.168.1.20:1234/v1', true), 'http://192.168.1.20:1234/v1');
});

test('error messages point at the other computer for a LAN server', () => {
  const refused = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
  const lan = friendlyError(refused, { kind: 'lmstudio', baseUrl: 'http://192.168.1.50:1234/v1' });
  assert.match(lan, /Serve on Local Network/);
  const local = friendlyError(refused, { kind: 'lmstudio', baseUrl: 'http://localhost:1234/v1' });
  assert.match(local, /Start Server/);
  assert.match(local, /another computer/);

  const timeout = friendlyError(new TimeoutError(10000), { kind: 'lmstudio', baseUrl: 'http://192.168.1.50:1234/v1' });
  assert.match(timeout, /asleep/);
  assert.match(timeout, /firewall/);
  const unreachable = Object.assign(new TypeError('fetch failed'), { cause: { code: 'EHOSTUNREACH' } });
  assert.match(friendlyError(unreachable, { kind: 'openai', baseUrl: 'http://gpu-box:8000/v1' }), /IP address has not changed/);

  assert.ok(isLocalUrl('http://127.0.0.1:1234/v1'));
  assert.ok(isLocalUrl('http://[::1]:1234/v1'));
  assert.ok(!isLocalUrl('http://192.168.1.50:1234/v1'));
  assert.ok(isLanUrl('http://192.168.1.50:1234/v1'));
  assert.ok(isLanUrl('http://10.0.0.7:1234'));
  assert.ok(isLanUrl('http://studio.local:1234'));
  assert.ok(!isLanUrl('https://api.deepseek.com'));
});
