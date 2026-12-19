/**
 * Exercises the HTTP client and model discovery against a mock server that imitates
 * LM Studio (OpenAI-compatible /v1 plus native /api/v1 and /api/v0) and a generic OpenAI-compatible server.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import * as http from 'node:http';
import { AddressInfo } from 'node:net';
import { ChatClient } from '../api/client';
import { discoverModels } from '../api/discovery';
import { resolveEndpoint } from '../api/endpoint';
import { ApiError, isContextOverflowError, extractContextLimit } from '../api/errors';

interface Recorded {
  url: string;
  auth?: string;
  body?: any;
}

let server: http.Server;
let base = '';
const requests: Recorded[] = [];
let mode: 'lmstudio-v1' | 'lmstudio-v0' | 'generic' | 'llamacpp' = 'lmstudio-v1';
let chatScenario: 'stream-tools' | 'reject-stream-options' | 'json' | 'overflow' | 'stream-error' = 'stream-tools';
let rejectedStreamOptions = false;

function sse(res: http.ServerResponse, chunks: unknown[]): void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const payload = chunks.map((c) => `data: ${typeof c === 'string' ? c : JSON.stringify(c)}\n\n`).join('');
  // Split at awkward places to exercise line buffering.
  const cut1 = Math.floor(payload.length / 3);
  const cut2 = Math.floor((payload.length * 2) / 3);
  res.write(payload.slice(0, cut1));
  res.write(payload.slice(cut1, cut2));
  res.end(payload.slice(cut2));
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

before(async () => {
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : undefined;
      requests.push({ url: req.url ?? '', auth: req.headers.authorization, body });
      const url = req.url ?? '';

      if (url === '/v1/models') {
        if (mode === 'generic') {
          return json(res, 200, {
            object: 'list',
            data: [
              { id: 'gpt-4o-mini', object: 'model', context_length: 128000 },
              { id: 'text-embedding-3-small', object: 'model' },
              { id: 'qwen-vllm', object: 'model', max_model_len: 32768 },
            ],
          });
        }
        if (mode === 'llamacpp') {
          return json(res, 200, { object: 'list', data: [{ id: 'local.gguf', object: 'model', meta: {} }] });
        }
        return json(res, 200, {
          object: 'list',
          data: [
            { id: 'qwen/qwen3-8b', object: 'model' },
            { id: 'google/gemma-3-12b', object: 'model' },
            { id: 'text-embedding-nomic-embed-text-v1.5', object: 'model' },
          ],
        });
      }
      if (url === '/props' && mode === 'llamacpp') {
        return json(res, 200, { default_generation_settings: { n_ctx: 6144 } });
      }
      if (url === '/api/v1/models' && mode === 'lmstudio-v1') {
        return json(res, 200, {
          models: [
            {
              type: 'llm',
              key: 'qwen/qwen3-8b',
              loaded_instances: [{ id: 'qwen/qwen3-8b', config: { context_length: 16384 } }],
              max_context_length: 40960,
              capabilities: { vision: false, trained_for_tool_use: true },
            },
            { type: 'llm', key: 'google/gemma-3-12b', loaded_instances: [], max_context_length: 131072 },
            { type: 'embedding', key: 'text-embedding-nomic-embed-text-v1.5', loaded_instances: [], max_context_length: 2048 },
          ],
        });
      }
      if (url === '/api/v0/models' && mode === 'lmstudio-v0') {
        return json(res, 200, {
          object: 'list',
          data: [
            { id: 'qwen/qwen3-8b', type: 'llm', state: 'loaded', max_context_length: 40960, loaded_context_length: 8192 },
            { id: 'google/gemma-3-12b', type: 'llm', state: 'not-loaded', max_context_length: 131072 },
            { id: 'text-embedding-nomic-embed-text-v1.5', type: 'embeddings', state: 'not-loaded', max_context_length: 2048 },
          ],
        });
      }
      if (url === '/v1/chat/completions') {
        if (chatScenario === 'reject-stream-options' && body?.stream_options) {
          rejectedStreamOptions = true;
          return json(res, 400, { error: { message: "Unrecognized request argument supplied: stream_options" } });
        }
        if (chatScenario === 'overflow') {
          return json(res, 400, {
            error: 'Trying to keep the first 9000 tokens when context the overflows. However, the model is loaded with context length of only 4096 tokens, which is not enough.',
          });
        }
        if (chatScenario === 'json') {
          return json(res, 200, {
            choices: [{ message: { role: 'assistant', content: '<think>hmm</think>Final answer' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 42, completion_tokens: 3, total_tokens: 45 },
          });
        }
        if (chatScenario === 'stream-error') {
          return sse(res, [{ choices: [{ delta: { content: 'partial' } }] }, { error: { message: 'Model crashed' } }]);
        }
        return sse(res, [
          { choices: [{ delta: { role: 'assistant', reasoning_content: 'Need to read ' } }] },
          { choices: [{ delta: { reasoning_content: 'the file.' } }] },
          { choices: [{ delta: { content: 'Reading <thi' } }] },
          { choices: [{ delta: { content: 'nk>secret</think>now.' } }] },
          { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '' } }] } }] },
          { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '{"path":' } }] } }] },
          { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: ' "src/a.ts"}' } }] } }] },
          { choices: [{ delta: { tool_calls: [{ index: 1, id: 'call_2', function: { name: 'list_files', arguments: '{}' } }] } }] },
          { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
          { choices: [], usage: { prompt_tokens: 1234, completion_tokens: 56, total_tokens: 1290 } },
          '[DONE]',
        ]);
      }
      json(res, 404, { error: `No route ${url}` });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
  server.close();
});

test('LM Studio (0.4 REST API): models, loaded context and embedding filtering', async () => {
  mode = 'lmstudio-v1';
  const { models, warnings } = await discoverModels(resolveEndpoint('lmstudio', `${base}/v1`, 'lm-key'));
  assert.deepEqual(warnings, []);
  assert.deepEqual(
    models.map((m) => m.id),
    ['qwen/qwen3-8b', 'google/gemma-3-12b'],
  );
  const qwen = models[0];
  assert.equal(qwen.loaded, true);
  assert.equal(qwen.loadedContext, 16384);
  assert.equal(qwen.maxContext, 40960);
  assert.equal(qwen.toolUse, true);
  const gemma = models[1];
  assert.equal(gemma.loaded, false);
  assert.equal(gemma.loadedContext, undefined);
  assert.equal(gemma.maxContext, 131072);
  assert.ok(requests.some((r) => r.url === '/api/v1/models' && r.auth === 'Bearer lm-key'));
});

test('LM Studio (0.3 REST API fallback)', async () => {
  mode = 'lmstudio-v0';
  const { models } = await discoverModels(resolveEndpoint('lmstudio', base));
  assert.equal(models.length, 2);
  assert.equal(models[0].id, 'qwen/qwen3-8b');
  assert.equal(models[0].loadedContext, 8192);
  assert.equal(models[1].maxContext, 131072);
});

test('generic OpenAI-compatible server: context fields from /models', async () => {
  mode = 'generic';
  const { models } = await discoverModels(resolveEndpoint('openai', `${base}/v1`, 'sk-test'));
  assert.deepEqual(
    models.map((m) => [m.id, m.loadedContext]),
    [
      ['gpt-4o-mini', 128000],
      ['qwen-vllm', 32768],
    ],
  );
});

test('llama.cpp server: context from /props', async () => {
  mode = 'llamacpp';
  const { models } = await discoverModels(resolveEndpoint('openai', `${base}/v1`));
  assert.equal(models[0].loadedContext, 6144);
});

test('unreachable server produces a network error', async () => {
  await assert.rejects(discoverModels(resolveEndpoint('openai', 'http://127.0.0.1:9/v1')));
});

test('streaming chat: text, reasoning, think tags, split tool calls and usage', async () => {
  chatScenario = 'stream-tools';
  const client = new ChatClient(resolveEndpoint('lmstudio', base, 'k'));
  let streamedText = '';
  let streamedReasoning = '';
  const result = await client.chat({
    model: 'qwen/qwen3-8b',
    messages: [{ role: 'user', content: 'hi' }],
    tools: [{ type: 'function', function: { name: 'read_file', description: 'd', parameters: { type: 'object', properties: {} } } }],
    maxTokens: 512,
    onText: (d) => (streamedText += d),
    onReasoning: (d) => (streamedReasoning += d),
  });
  assert.equal(result.content, 'Reading now.');
  assert.equal(streamedText, 'Reading now.');
  assert.equal(result.reasoning, 'Need to read the file.secret');
  assert.equal(streamedReasoning, result.reasoning);
  assert.equal(result.toolCalls.length, 2);
  assert.deepEqual(result.toolCalls[0], { id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"path": "src/a.ts"}' } });
  assert.equal(result.toolCalls[1].function.name, 'list_files');
  assert.deepEqual(result.usage, { promptTokens: 1234, completionTokens: 56, totalTokens: 1290 });
  assert.equal(result.finishReason, 'tool_calls');
  const sent = requests.filter((r) => r.url === '/v1/chat/completions').pop()!;
  assert.equal(sent.body.stream, true);
  assert.deepEqual(sent.body.stream_options, { include_usage: true });
  assert.equal(sent.body.max_tokens, 512);
  assert.equal(sent.body.tools.length, 1);
  assert.equal(sent.auth, 'Bearer k');
});

test('client retries without stream_options when the server rejects it', async () => {
  chatScenario = 'reject-stream-options';
  rejectedStreamOptions = false;
  const client = new ChatClient(resolveEndpoint('openai', `${base}/v1`));
  const result = await client.chat({ model: 'm', messages: [{ role: 'user', content: 'hi' }] });
  assert.ok(rejectedStreamOptions);
  assert.equal(result.content, 'Reading now.');
});

test('non-streaming JSON responses are handled', async () => {
  chatScenario = 'json';
  const client = new ChatClient(resolveEndpoint('openai', `${base}/v1`));
  const result = await client.chat({ model: 'm', messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(result.content, 'Final answer');
  assert.equal(result.reasoning, 'hmm');
  assert.equal(result.usage?.promptTokens, 42);
});

test('context overflow from the server surfaces as a recognizable error', async () => {
  chatScenario = 'overflow';
  const client = new ChatClient(resolveEndpoint('lmstudio', base));
  const err = await client.chat({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }).catch((e) => e);
  assert.ok(err instanceof ApiError);
  assert.equal(err.status, 400);
  assert.ok(isContextOverflowError(err));
  assert.equal(extractContextLimit(err), 4096);
});

test('errors sent inside the stream are raised', async () => {
  chatScenario = 'stream-error';
  const client = new ChatClient(resolveEndpoint('lmstudio', base));
  await assert.rejects(client.chat({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }), /Model crashed/);
});

test('aborting a request rejects promptly', async () => {
  chatScenario = 'stream-tools';
  const client = new ChatClient(resolveEndpoint('lmstudio', base));
  const ctrl = new AbortController();
  ctrl.abort();
  await assert.rejects(client.chat({ model: 'm', messages: [{ role: 'user', content: 'hi' }], signal: ctrl.signal }));
});
