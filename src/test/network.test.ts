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
import { friendlyError, isLanUrl, isLocalUrl } from '../api/errors';
import { fetchWithRetry, isTransientNetworkError, networkErrorCode, RetryInfo, rewriteLocalhost, TimeoutError } from '../api/http';

/** What the server does with the next requests, in order; afterwards it answers normally. */
type Behaviour = 'drop' | 'busy' | 'stall' | 'ok';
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
