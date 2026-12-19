import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, extractContextLimit, isContextOverflowError, isToolsUnsupportedError } from '../api/errors';
import { resolveEndpoint } from '../api/endpoint';
import { splitReasoning, ThinkTagParser } from '../api/thinkParser';
import { parseTextToolCalls } from '../agent/textToolCalls';
import { buildSystemPrompt } from '../agent/systemPrompt';

test('resolveEndpoint normalizes LM Studio and OpenAI-compatible URLs', () => {
  assert.deepEqual(resolveEndpoint('lmstudio', 'http://localhost:1234/v1'), {
    kind: 'lmstudio',
    root: 'http://localhost:1234',
    apiBase: 'http://localhost:1234/v1',
    apiKey: undefined,
  });
  assert.equal(resolveEndpoint('lmstudio', 'localhost:1234').apiBase, 'http://localhost:1234/v1');
  assert.equal(resolveEndpoint('lmstudio', 'http://10.0.0.5:1234/api/v0/').root, 'http://10.0.0.5:1234');
  assert.equal(resolveEndpoint('lmstudio', '').apiBase, 'http://localhost:1234/v1');
  assert.equal(resolveEndpoint('openai', 'https://api.openai.com/v1/').apiBase, 'https://api.openai.com/v1');
  assert.equal(resolveEndpoint('openai', 'https://openrouter.ai/api/v1').apiBase, 'https://openrouter.ai/api/v1');
  assert.equal(resolveEndpoint('openai', 'http://localhost:8000').apiBase, 'http://localhost:8000/v1');
  assert.equal(resolveEndpoint('openai', 'http://localhost:8000/v1/chat/completions').apiBase, 'http://localhost:8000/v1');
  assert.equal(resolveEndpoint('openai', 'http://localhost:8080/v1').root, 'http://localhost:8080');
  assert.equal(resolveEndpoint('openai', 'https://x.test/v1', '  sk-123 ').apiKey, 'sk-123');
  assert.throws(() => resolveEndpoint('openai', ''));
});

test('context overflow errors are recognized and their limit extracted', () => {
  const openai = new ApiError(
    "HTTP 400: This model's maximum context length is 8192 tokens. However, your messages resulted in 9500 tokens.",
    400,
  );
  assert.ok(isContextOverflowError(openai));
  assert.equal(extractContextLimit(openai), 8192);

  const lmstudio = new ApiError(
    'HTTP 400: Trying to keep the first 6523 tokens when context the overflows. However, the model is loaded with context length of only 4096 tokens, which is not enough.',
    400,
  );
  assert.ok(isContextOverflowError(lmstudio));
  assert.equal(extractContextLimit(lmstudio), 4096);

  const llamacpp = new ApiError(
    'HTTP 400: the request exceeds the available context size, try increasing it',
    400,
    '{"error":{"code":400,"message":"the request exceeds the available context size, try increasing it","type":"exceed_context_size_error","n_prompt_tokens":5000,"n_ctx":4096}}',
  );
  assert.ok(isContextOverflowError(llamacpp));
  assert.equal(extractContextLimit(llamacpp), 4096);

  const vllm = new ApiError("HTTP 400: This model's maximum context length is 32,768 tokens. However, you requested 40000 tokens", 400);
  assert.equal(extractContextLimit(vllm), 32768);

  assert.ok(!isContextOverflowError(new ApiError('HTTP 401: Invalid API key', 401)));
  assert.ok(!isContextOverflowError(new Error('fetch failed')));
});

test('tool-support errors are recognized', () => {
  assert.ok(isToolsUnsupportedError(new ApiError('HTTP 400: registry.ollama.ai/library/gemma does not support tools', 400)));
  assert.ok(isToolsUnsupportedError(new ApiError('HTTP 400: "auto" tool choice requires --enable-auto-tool-choice', 400)));
  assert.ok(!isToolsUnsupportedError(new ApiError('HTTP 500: out of memory', 500)));
});

test('ThinkTagParser routes reasoning even when tags are split across chunks', () => {
  let text = '';
  let think = '';
  const p = new ThinkTagParser(
    (s) => (text += s),
    (s) => (think += s),
  );
  for (const chunk of ['<thi', 'nk>plan ', 'the work</th', 'ink>Hello', ' <', 'b>world</b>']) p.push(chunk);
  p.flush();
  assert.equal(think, 'plan the work');
  assert.equal(text, 'Hello <b>world</b>');
});

test('splitReasoning handles complete, dangling and unterminated think tags', () => {
  assert.deepEqual(splitReasoning('<think>a</think>answer'), { content: 'answer', reasoning: 'a' });
  assert.deepEqual(splitReasoning('reasoning only</think>\n\nanswer'), { content: 'answer', reasoning: 'reasoning only' });
  assert.deepEqual(splitReasoning('answer<think>cut off'), { content: 'answer', reasoning: 'cut off' });
  assert.deepEqual(splitReasoning('plain'), { content: 'plain', reasoning: '' });
});

test('text tool calls (Hermes/Qwen format) are recovered', () => {
  const { calls, rest } = parseTextToolCalls(
    'Let me look.\n<tool_call>\n{"name": "read_file", "arguments": {"path": "src/a.ts"}}\n</tool_call>',
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].function.name, 'read_file');
  assert.deepEqual(JSON.parse(calls[0].function.arguments), { path: 'src/a.ts' });
  assert.equal(rest, 'Let me look.');
  assert.equal(parseTextToolCalls('<tool_call>not json</tool_call>').calls.length, 0);
});

test('system prompt is stable and mode-specific', () => {
  const base = { mode: 'act' as const, workspaceFolders: ['/w'], platform: 'Linux', shellLabel: 'bash', shellHint: '' };
  assert.equal(buildSystemPrompt(base), buildSystemPrompt(base));
  assert.match(buildSystemPrompt(base), /\[Conversation summary\]/);
  assert.match(buildSystemPrompt(base), /Never change the persistent PATH/);
  assert.match(buildSystemPrompt({ ...base, mode: 'plan' }), /PLAN MODE[\s\S]*switch to Act mode/);
  assert.doesNotMatch(buildSystemPrompt({ ...base, mode: 'plan' }), /run_command/);
  assert.match(buildSystemPrompt({ ...base, mode: 'chat' }), /Tools are disabled/);
});
