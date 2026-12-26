import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChatMessage } from '../types';
import { estimateMessageTokens, estimateTextTokens, TokenCalibration } from '../context/tokens';
import {
  attachSummary,
  chunkEntries,
  compactConversation,
  CONTINUE_PROMPT,
  findCompactionBoundary,
  shrinkToFit,
  stripSummaryBlock,
  SUMMARY_MARKER,
} from '../context/compactor';
import { pruneHistory } from '../context/pruner';
import { resolveContextWindow } from '../context/contextWindow';

const est = (m: ChatMessage) => estimateMessageTokens(m);

function toolRound(i: number, resultSize = 2000): ChatMessage[] {
  return [
    {
      role: 'assistant',
      content: `Step ${i}`,
      tool_calls: [{ id: `c${i}`, type: 'function', function: { name: 'read_file', arguments: `{"path":"f${i}.ts"}` } }],
    },
    { role: 'tool', tool_call_id: `c${i}`, content: 'x'.repeat(resultSize) },
  ];
}

test('token estimate grows with text and counts non-ASCII more heavily', () => {
  assert.equal(estimateTextTokens(''), 0);
  assert.equal(estimateTextTokens('a'.repeat(350)), 100);
  assert.ok(estimateTextTokens('日本語'.repeat(10)) > estimateTextTokens('abc'.repeat(10)));
});

test('calibration converges toward the real ratio', () => {
  const c = new TokenCalibration();
  c.observe(1000, 1500);
  assert.equal(c.ratio, 1.5);
  c.observe(1000, 1500);
  assert.ok(Math.abs(c.ratio - 1.5) < 1e-9);
  c.observe(10, 1000); // too small to trust
  assert.ok(Math.abs(c.ratio - 1.5) < 1e-9);
  assert.equal(c.apply(100), 150);
});

test('compaction boundary never starts at a tool result', () => {
  const history: ChatMessage[] = [{ role: 'user', content: 'task' }];
  for (let i = 0; i < 10; i++) history.push(...toolRound(i));
  for (const budget of [100, 700, 1500, 3000, 100000]) {
    const b = findCompactionBoundary(history, budget, est);
    assert.notEqual(history[b]?.role, 'tool', `budget ${budget}`);
  }
  // With a huge budget everything is kept.
  assert.equal(findCompactionBoundary(history, 1e9, est), 0);
  // With a tiny budget the latest assistant/tool group is still kept.
  assert.equal(findCompactionBoundary(history, 1, est), history.length - 2);
});

test('compactConversation summarizes old messages and keeps a valid tail', async () => {
  const history: ChatMessage[] = [{ role: 'user', content: 'Refactor the parser' }];
  for (let i = 0; i < 30; i++) history.push(...toolRound(i));
  const calls: string[] = [];
  const result = await compactConversation({
    history,
    originalTask: 'Refactor the parser',
    contextWindow: 8192,
    estimate: est,
    summarize: async (_system, user) => {
      calls.push(user);
      return `summary #${calls.length}`;
    },
  });
  assert.ok(calls.length >= 1, 'summarizer called');
  assert.equal(result.summary, `summary #${calls.length}`);
  assert.ok(result.summarizedMessages > 0);
  assert.equal(result.history[0].role, 'user');
  assert.ok(result.history[0].content.startsWith(SUMMARY_MARKER));
  assert.match(result.history[0].content, /Original request from the user:\nRefactor the parser/);
  assert.match(result.history[0].content, new RegExp(`Summary of the work so far:\\nsummary #${calls.length}`));
  assert.ok(result.history[0].content.endsWith(CONTINUE_PROMPT));
  // Every tool result in the tail still has its tool call.
  const callIds = new Set(result.history.flatMap((m) => (m.role === 'assistant' ? (m.tool_calls ?? []).map((c) => c.id) : [])));
  for (const m of result.history) if (m.role === 'tool') assert.ok(callIds.has(m.tool_call_id));
  const tailTokens = result.history.reduce((s, m) => s + est(m), 0);
  assert.ok(tailTokens <= 8192 * 0.5, `tail ${tailTokens} tokens`);
  // Later chunks build on the previous summary.
  if (calls.length > 1) assert.match(calls[1], /Existing summary:\nsummary #1/);
});

test('compactConversation falls back to a basic summary when the model fails', async () => {
  const history: ChatMessage[] = [{ role: 'user', content: 'Build feature X' }];
  for (let i = 0; i < 20; i++) history.push(...toolRound(i));
  const result = await compactConversation({
    history,
    contextWindow: 4096,
    estimate: est,
    summarize: async () => {
      throw new Error('model crashed');
    },
  });
  assert.equal(result.usedFallback, true);
  assert.equal(result.error, 'model crashed');
  assert.match(result.summary ?? '', /User: Build feature X/);
  assert.match(result.summary ?? '', /Tool read_file/);
});

test('compactConversation rethrows when cancelled', async () => {
  const history: ChatMessage[] = [{ role: 'user', content: 'task' }];
  for (let i = 0; i < 20; i++) history.push(...toolRound(i));
  const ctrl = new AbortController();
  await assert.rejects(
    compactConversation({
      history,
      contextWindow: 4096,
      estimate: est,
      signal: ctrl.signal,
      summarize: async () => {
        ctrl.abort();
        throw new Error('aborted');
      },
    }),
  );
});

test('force compaction summarizes everything before the latest user message', async () => {
  const history: ChatMessage[] = [
    { role: 'user', content: 'first' },
    { role: 'assistant', content: 'ok' },
    { role: 'user', content: 'second' },
    { role: 'assistant', content: 'done' },
  ];
  const result = await compactConversation({
    history,
    contextWindow: 32768,
    force: true,
    estimate: est,
    summarize: async () => 'S',
  });
  assert.equal(result.summarizedMessages, 2);
  assert.equal(result.history.length, 2);
  // The summary is merged into the kept user message (no two user turns in a row).
  assert.ok(result.history[0].content.startsWith(SUMMARY_MARKER));
  assert.ok(result.history[0].content.endsWith('\n\n---\n\nsecond'));
  assert.equal(result.history[1].content, 'done');
});

test('a precomputed (in-context) summary skips the transcript summarizer', async () => {
  const history: ChatMessage[] = [{ role: 'user', content: 'task' }];
  for (let i = 0; i < 20; i++) history.push(...toolRound(i));
  let called = false;
  const result = await compactConversation({
    history,
    contextWindow: 8192,
    precomputedSummary: 'from the model, in context',
    estimate: est,
    summarize: async () => {
      called = true;
      return 'x';
    },
  });
  assert.equal(called, false);
  assert.equal(result.summary, 'from the model, in context');
  assert.match(result.history[0].content, /from the model, in context/);
});

test('re-compaction replaces the old summary block and does not feed it to the summarizer twice', async () => {
  const first = attachSummary('OLD SUMMARY', 'task', [{ role: 'user', content: 'next step' }]);
  assert.equal(stripSummaryBlock(first[0].content), 'next step');
  const history: ChatMessage[] = [...first];
  for (let i = 0; i < 20; i++) history.push(...toolRound(i));
  let transcript = '';
  const result = await compactConversation({
    history,
    previousSummary: 'OLD SUMMARY',
    contextWindow: 4096,
    estimate: est,
    summarize: async (_s, user) => {
      transcript += user;
      return 'NEW SUMMARY';
    },
  });
  assert.equal(transcript.split('OLD SUMMARY').length - 1, 1, 'old summary appears once (as "Existing summary")');
  assert.match(transcript, /USER:\nnext step/);
  assert.equal(result.history[0].content.split(SUMMARY_MARKER).length - 1, 1);
  assert.match(result.history[0].content, /NEW SUMMARY/);
  assert.doesNotMatch(result.history[0].content, /OLD SUMMARY/);
});

test('pruning removes superseded file copies and trims old command output, keeping the newest copy', () => {
  const big = 'x'.repeat(3000);
  const call = (id: string, name: string, args: unknown): ChatMessage => ({
    role: 'assistant',
    content: '',
    tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
  });
  const result = (id: string, content: string): ChatMessage => ({ role: 'tool', tool_call_id: id, content });
  const history: ChatMessage[] = [
    { role: 'user', content: 'go' },
    call('r1', 'read_file', { path: 'src/a.ts' }),
    result('r1', `src/a.ts (80 lines)\n${big}`),
    call('w1', 'write_file', { path: './src/a.ts', content: big }),
    result('w1', 'Updated src/a.ts (80 lines).'),
    call('c1', 'run_command', { command: 'npm install' }),
    result('c1', `Exit code: 0\n${'log line\n'.repeat(500)}`),
    call('p1', 'read_file', { path: 'src/a.ts', start_line: 10, end_line: 20 }),
    result('p1', 'src/a.ts (lines 10-20 of 80)\npartial'),
    call('r2', 'read_file', { path: 'src\\a.ts' }),
    result('r2', `src/a.ts (80 lines)\n${big}`),
    call('r3', 'read_file', { path: 'src/other.ts' }),
    result('r3', `src/other.ts (10 lines)\n${big}`),
    call('c2', 'run_command', { command: 'npm test' }),
    result('c2', `Exit code: 1\n${'fail\n'.repeat(500)}`),
  ];
  const out = pruneHistory(history, { protectFrom: 13, platform: 'win32' });
  assert.equal(out.changed, true);
  assert.equal(out.supersededReads, 2); // r1 and the partial read p1
  assert.equal(out.supersededWrites, 1); // w1's content
  assert.equal(out.trimmedOutputs, 1); // c1 only: c2 is in the protected recent part
  assert.match(out.history[2].content, /^src\/a\.ts \(80 lines\)\n\[Content omitted/);
  assert.equal(JSON.parse((out.history[3] as any).tool_calls[0].function.arguments).path, './src/a.ts');
  assert.match(JSON.parse((out.history[3] as any).tool_calls[0].function.arguments).content, /newer copy/);
  assert.ok(out.history[6].content.length < 1500);
  assert.match(out.history[8].content, /omitted/);
  assert.equal(out.history[10].content, history[10].content, 'newest copy kept');
  assert.equal(out.history[12].content, history[12].content, 'other files untouched');
  assert.equal(out.history[14].content, history[14].content, 'recent output untouched');
  // Idempotent: a second pass changes nothing.
  assert.equal(pruneHistory(out.history, { protectFrom: 13, platform: 'win32' }).changed, false);
  // The input is not mutated.
  assert.match(history[2].content, /x{100}/);
});

test('shrinkToFit trims tool output and huge tool-call arguments but keeps valid JSON', () => {
  const messages: ChatMessage[] = [
    { role: 'user', content: 'write it' },
    {
      role: 'assistant',
      content: '',
      tool_calls: [{ id: 'w', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: 'a.ts', content: 'y'.repeat(50000) }) } }],
    },
    { role: 'tool', tool_call_id: 'w', content: 'z'.repeat(50000) },
  ];
  const { messages: out, trimmed } = shrinkToFit(messages, 3000, est);
  assert.ok(trimmed >= 2);
  const total = out.reduce((s, m) => s + est(m), 0);
  assert.ok(total <= 3000, `total ${total}`);
  const call = out[1].role === 'assistant' ? out[1].tool_calls![0] : undefined;
  assert.equal(JSON.parse(call!.function.arguments).path, 'a.ts');
  assert.equal(out[0].content, 'write it');
});

test('chunkEntries respects the budget and splits oversized entries', () => {
  const chunks = chunkEntries(['a'.repeat(3500), 'b'.repeat(100), 'c'.repeat(100)], 500);
  for (const c of chunks) assert.ok(estimateTextTokens(c) <= 520, `chunk ${estimateTextTokens(c)}`);
  assert.ok(chunks.length >= 3);
});

test('context window resolution priority', () => {
  const lmLoaded = { id: 'm', loaded: true, loadedContext: 16384, maxContext: 131072 };
  assert.equal(resolveContextWindow({ kind: 'lmstudio', model: lmLoaded, defaultContext: 8192 }).contextWindow, 16384);
  assert.equal(resolveContextWindow({ kind: 'lmstudio', model: lmLoaded, override: 4096, defaultContext: 8192 }).source, 'override');
  // Live LM Studio data beats a learned limit; a learned limit beats generic server data.
  assert.equal(resolveContextWindow({ kind: 'lmstudio', model: lmLoaded, learned: 4096, defaultContext: 8192 }).contextWindow, 16384);
  assert.equal(
    resolveContextWindow({ kind: 'openai', model: { id: 'x', loadedContext: 32768 }, learned: 8000, defaultContext: 8192 }).contextWindow,
    8000,
  );
  // Not-loaded LM Studio model: never assume the full model maximum.
  const notLoaded = resolveContextWindow({ kind: 'lmstudio', model: { id: 'm', loaded: false, maxContext: 131072 }, defaultContext: 8192 });
  assert.equal(notLoaded.contextWindow, 8192);
  assert.equal(resolveContextWindow({ kind: 'openai', model: { id: 'x', maxContext: 65536 }, defaultContext: 8192 }).source, 'model-max');
  assert.equal(resolveContextWindow({ kind: 'openai', defaultContext: 12000 }).contextWindow, 12000);
  // Not loaded right now, but seen loaded before: that size, never more than the model maximum.
  const remembered = resolveContextWindow({ kind: 'lmstudio', model: { id: 'm', loaded: false, maxContext: 131072 }, lastLoaded: 32000, defaultContext: 8192 });
  assert.deepEqual([remembered.contextWindow, remembered.source], [32000, 'remembered']);
  assert.equal(resolveContextWindow({ kind: 'lmstudio', model: { id: 'm', loaded: false, maxContext: 16384 }, lastLoaded: 32000, defaultContext: 8192 }).contextWindow, 16384);
  assert.equal(resolveContextWindow({ kind: 'lmstudio', lastLoaded: 32000, defaultContext: 8192 }).contextWindow, 32000, 'model details unavailable');
  // The live value wins; a limit learned from an error since then too; other servers ignore it.
  assert.equal(resolveContextWindow({ kind: 'lmstudio', model: lmLoaded, lastLoaded: 32000, defaultContext: 8192 }).contextWindow, 16384);
  assert.equal(resolveContextWindow({ kind: 'lmstudio', model: { id: 'm', loaded: false }, learned: 20000, lastLoaded: 32000, defaultContext: 8192 }).contextWindow, 20000);
  assert.equal(resolveContextWindow({ kind: 'openai', lastLoaded: 32000, defaultContext: 8192 }).contextWindow, 8192);
});
