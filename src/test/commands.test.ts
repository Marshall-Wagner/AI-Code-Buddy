import { test } from 'node:test';
import assert from 'node:assert/strict';
import { codeReviewPrompt, explainPrompt, fixPrompt, parseSlashCommand, SLASH_COMMANDS, slashHelpText } from '../agent/slashCommands';
import { toWireMessages } from '../api/client';
import { isOpenAiNonChatModel } from '../api/discovery';
import { resolveEndpoint } from '../api/endpoint';
import { ApiError, isContextOverflowError } from '../api/errors';
import { resolveContextWindow } from '../context/contextWindow';
import { findPreset } from '../presets';
import { pruneHistory } from '../context/pruner';
import { estimateMessageTokens } from '../context/tokens';
import { ChatMessage } from '../types';

test('slash commands are parsed, paths starting with / are not', () => {
  assert.deepEqual(parseSlashCommand('/compact'), { name: 'compact', args: '' });
  assert.deepEqual(parseSlashCommand('  /Code-Review   src/app.ts  '), { name: 'code-review', args: 'src/app.ts' });
  assert.deepEqual(parseSlashCommand('/compact focus on\nthe API'), { name: 'compact', args: 'focus on\nthe API' });
  assert.equal(parseSlashCommand('/src/app.ts crashes on start'), undefined);
  assert.equal(parseSlashCommand('please /compact'), undefined);
  assert.equal(parseSlashCommand('/'), undefined);
});

test('help lists every command', () => {
  const help = slashHelpText();
  for (const c of SLASH_COMMANDS) assert.ok(help.includes(`/${c.name}`), c.name);
});

test('code review prompts include the diff, untracked files and focus', () => {
  const p = codeReviewPrompt({ agentMode: true, diff: 'diff --git a/x b/x\n+```oops```', untracked: ['new.ts'], focus: 'security' });
  assert.match(p, /severity \(critical \/ major \/ minor \/ nit\)/);
  assert.match(p, /Pay special attention to: security/);
  assert.match(p, /````diff\ndiff --git a\/x b\/x\n\+```oops```\n````/);
  assert.match(p, /- new\.ts/);
  assert.match(codeReviewPrompt({ agentMode: true, target: 'src' }), /Review the code in `src`\. Read the relevant files first/);
  assert.match(codeReviewPrompt({ agentMode: false, target: 'a.ts', targetContent: 'let x = 1;' }), /```\nlet x = 1;\n```/);
});

test('explain and fix prompts', () => {
  assert.match(explainPrompt({ file: 'a.ts', code: 'f()', language: 'typescript', startLine: 3, endLine: 4 }), /`a\.ts` \(lines 3-4\):\n\n```typescript\nf\(\)\n```/);
  const fix = fixPrompt('a.ts', [{ line: 2, column: 5, severity: 'error', message: "Cannot find name 'x'.", source: 'ts', code: '2304' }], true);
  assert.match(fix, /- line 2:5 \[error\] Cannot find name 'x'\. \(ts 2304\)/);
  assert.match(fix, /replace_in_file/);
});

test('images are sent as OpenAI image_url content parts', () => {
  const wire = toWireMessages([
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'What is this?', images: [{ name: 'a.png', dataUrl: 'data:image/png;base64,AAAA' }] },
    { role: 'user', content: 'plain' },
  ]) as any[];
  assert.deepEqual(wire[1], {
    role: 'user',
    content: [
      { type: 'text', text: 'What is this?' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
    ],
  });
  assert.deepEqual(wire[2], { role: 'user', content: 'plain' });
  assert.equal('images' in wire[2], false);
});

test('reasoning_content is sent only when enabled and the internal field never leaks', () => {
  const msgs: ChatMessage[] = [
    { role: 'user', content: 'hi' },
    { role: 'assistant', content: '', reasoning: 'think', tool_calls: [{ id: 'c', type: 'function', function: { name: 'x', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'c', content: 'r' },
    { role: 'assistant', content: 'done' },
  ];
  const off = toWireMessages(msgs) as any[];
  assert.deepEqual(off[1], { role: 'assistant', content: '', tool_calls: msgs[1].role === 'assistant' ? msgs[1].tool_calls : [] });
  assert.equal('reasoning' in off[1], false);
  assert.equal('reasoning_content' in off[3], false);
  const on = toWireMessages(msgs, { sendReasoning: true }) as any[];
  assert.equal(on[1].reasoning_content, 'think');
  assert.equal(on[3].reasoning_content, '');
});

test('presets, OpenAI model filtering, and provider overflow messages', () => {
  const deepseek = findPreset('deepseek')!;
  assert.equal(deepseek.sendReasoning, true);
  assert.equal(deepseek.assumedContextWindow, 1_000_000);
  assert.equal(resolveEndpoint(deepseek.kind, deepseek.baseUrl).apiBase, 'https://api.deepseek.com/v1');
  assert.equal(resolveEndpoint('openai', findPreset('zai-coding')!.baseUrl).apiBase, 'https://api.z.ai/api/coding/paas/v4');
  for (const id of ['gpt-4o-realtime-preview', 'gpt-image-1', 'tts-1', 'text-embedding-3-small', 'omni-moderation-latest', 'gpt-4o-mini-transcribe', 'sora-2']) {
    assert.ok(isOpenAiNonChatModel(id), id);
  }
  for (const id of ['gpt-5', 'gpt-4.1-mini', 'o4-mini', 'gpt-4o']) assert.ok(!isOpenAiNonChatModel(id), id);
  assert.ok(isContextOverflowError(new ApiError('HTTP 400: Prompt exceeds max length', 400)));
  assert.ok(isContextOverflowError(new ApiError('HTTP 400: Your input exceeds the context window of this model.', 400)));
  const ctx = resolveContextWindow({ kind: 'openai', model: { id: 'gpt-5' }, presetContext: 128000, defaultContext: 8192 });
  assert.deepEqual([ctx.contextWindow, ctx.source], [128000, 'preset']);
  // A context size reported by the server still wins over the preset's assumption.
  assert.equal(resolveContextWindow({ kind: 'openai', model: { id: 'x', loadedContext: 32000 }, presetContext: 128000, defaultContext: 8192 }).contextWindow, 32000);
});

test('images count toward the token estimate and old ones are pruned', () => {
  const withImage: ChatMessage = { role: 'user', content: 'look', images: [{ name: 'shot.png', dataUrl: `data:image/png;base64,${'A'.repeat(100000)}` }] };
  // The estimate is per image, not per base64 character.
  assert.ok(estimateMessageTokens(withImage) > 900 && estimateMessageTokens(withImage) < 1100);
  const history: ChatMessage[] = [withImage, { role: 'assistant', content: 'a cat' }, { role: 'user', content: 'thanks', images: [{ name: 'new.png', dataUrl: 'data:,' }] }];
  const out = pruneHistory(history, { protectFrom: 2 });
  assert.equal(out.droppedImages, 1);
  assert.equal((out.history[0] as any).images, undefined);
  assert.match(out.history[0].content, /\[Attached image\(s\) removed to save context: shot\.png\]/);
  assert.equal((out.history[2] as any).images.length, 1, 'recent image kept');
});

test('command paths: spaces without quotes, quotes, @-mentions, absolute paths, and words after the path', async () => {
  const fs = require('node:fs') as typeof import('node:fs');
  const os = require('node:os') as typeof import('node:os');
  const path = require('node:path') as typeof import('node:path');
  const { splitLeadingPath, resolveExisting, firstWord, cleanPath } = require('../agent/commandPaths') as typeof import('../agent/commandPaths');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cmd-paths-'));
  fs.mkdirSync(path.join(root, 'image server (secure)', 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'image server (secure)', 'src', 'App.kt'), 'fun main() {}\n');

  let r = await splitLeadingPath('image server (secure)/src security and error handling', [root]);
  assert.equal(r.target?.abs, path.join(root, 'image server (secure)', 'src'));
  assert.equal(r.target?.isFile, false);
  assert.equal(r.rest, 'security and error handling');
  r = await splitLeadingPath('"image server (secure)" check the build', [root]);
  assert.equal(r.target?.abs, path.join(root, 'image server (secure)'));
  assert.equal(r.rest, 'check the build');
  r = await splitLeadingPath('@image server (secure)/src/App.kt', [root]);
  assert.equal(r.target?.isFile, true);
  assert.equal(r.rest, '');
  r = await splitLeadingPath(path.join(root, 'image server (secure)'), []);
  assert.ok(r.target, 'absolute path');
  r = await splitLeadingPath('correctness please', [root]);
  assert.equal(r.target, undefined);
  assert.equal(r.rest, 'correctness please');
  // A second workspace folder is searched too.
  assert.ok(await resolveExisting('src', [os.tmpdir(), path.join(root, 'image server (secure)')]));
  assert.equal(firstWord('  "a b" c'), '"a b"');
  assert.equal(cleanPath(' @"src/x" '), 'src/x');
});

test('command paths: a name is found deeper in the project; several places are all listed; build folders are skipped', async () => {
  const fs = require('node:fs') as typeof import('node:fs');
  const os = require('node:os') as typeof import('node:os');
  const path = require('node:path') as typeof import('node:path');
  const { findByName } = require('../agent/commandPaths') as typeof import('../agent/commandPaths');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cmd-find-'));
  for (const d of ['server/src/main/kotlin', 'android/app/src', 'node_modules/pkg/src', 'server/build/kotlin']) fs.mkdirSync(path.join(root, d), { recursive: true });
  fs.writeFileSync(path.join(root, 'server/src/main/kotlin/Application.kt'), '');
  const ignored = new Set(['node_modules', 'build']);
  const rel = (list: string[]) => list.map((p) => path.relative(root, p).split(path.sep).join('/'));

  assert.deepEqual(rel(await findByName([root], 'kotlin', ignored)), ['server/src/main/kotlin'], 'not the one in build/');
  assert.deepEqual(rel(await findByName([root], 'Application.kt', ignored)), ['server/src/main/kotlin/Application.kt']);
  assert.deepEqual(rel(await findByName([root], 'main/kotlin/', ignored)), ['server/src/main/kotlin'], 'the end of a path');
  assert.deepEqual(rel(await findByName([root], 'src', ignored)).sort(), ['android/app/src', 'server/src']);
  assert.deepEqual(rel(await findByName([root], 'APPLICATION.KT', ignored, { platform: 'win32' })), ['server/src/main/kotlin/Application.kt']);
  assert.deepEqual(await findByName([root], 'nothing', ignored), []);
  assert.deepEqual(await findByName([root], '../x', ignored), [], 'never outside the workspace');
});
