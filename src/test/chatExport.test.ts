import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'node:path';
import {
  chatTitle,
  ChatExportMeta,
  normalizeFileName,
  renderChatJson,
  renderChatMarkdown,
  resolveFolder,
  suggestFileBase,
} from '../chatExport';
import { UiItem } from '../protocol';

const meta: ChatExportMeta = {
  title: 'Fix the parser',
  savedAt: new Date(2026, 11, 18, 14, 32),
  profileName: 'LM Studio (local)',
  providerKind: 'lmstudio',
  baseUrl: 'http://localhost:1234/v1',
  model: 'qwen/qwen3-8b',
  contextWindow: 16384,
  contextDescription: 'Detected from LM Studio',
};

const items: UiItem[] = [
  { id: '1', type: 'user', text: 'Fix the parser please' },
  { id: '2', type: 'assistant', text: 'Looking at it.', reasoning: 'Need to read parser.ts', streaming: false },
  { id: '3', type: 'tool', name: 'read_file', summary: 'src/parser.ts', args: '{"path":"src/parser.ts"}', status: 'done', output: 'const x = ```tricky```;' },
  { id: '4', type: 'notice', level: 'info', text: 'Context compacted', details: '## Goal\n- fix parser' },
  { id: '5', type: 'assistant', text: 'Done.', reasoning: '', streaming: false },
];

test('generated file names are dated, readable and filesystem-safe', () => {
  const d = new Date(2026, 11, 18, 9, 5);
  assert.equal(suggestFileBase('Fix the Parser: crash on "empty" input!', d), 'chat-2026-12-18-0905-fix-the-parser-crash-on-empty');
  assert.equal(suggestFileBase('日本語だけ', d), 'chat-2026-12-18-0905');
  assert.equal(suggestFileBase('Chat session', d), 'chat-2026-12-18-0905');
  assert.equal(suggestFileBase('Café résumé', d), 'chat-2026-12-18-0905-cafe-resume');
});

test('user file names are cleaned and get the right extension', () => {
  assert.equal(normalizeFileName('my chat', 'markdown'), 'my chat.md');
  assert.equal(normalizeFileName('notes.md', 'markdown'), 'notes.md');
  assert.equal(normalizeFileName('notes.txt', 'markdown'), 'notes.txt');
  assert.equal(normalizeFileName('notes.md', 'json'), 'notes.json');
  assert.equal(normalizeFileName('notes.json', 'markdown'), 'notes.md');
  assert.equal(normalizeFileName('a/b\\c:d*?.md', 'markdown'), 'a-b-c-d--.md');
  assert.equal(normalizeFileName('trailing. ', 'json'), 'trailing.json');
  assert.throws(() => normalizeFileName('   ', 'markdown'), /Enter a file name/);
  assert.throws(() => normalizeFileName('con', 'markdown'), /reserved/);
});

test('folders resolve relative to the workspace and ~ to home', () => {
  const ws = path.resolve('/work/project');
  const home = path.resolve('/home/me');
  assert.equal(resolveFolder('chats', ws, home), path.join(ws, 'chats'));
  assert.equal(resolveFolder('~/chats', ws, home), path.join(home, 'chats'));
  assert.equal(resolveFolder(path.resolve('/abs/dir'), undefined, home), path.resolve('/abs/dir'));
  assert.throws(() => resolveFolder('relative', undefined, home), /absolute/);
  assert.throws(() => resolveFolder('  ', ws, home), /Enter a folder/);
});

test('chat title comes from the original task', () => {
  assert.equal(chatTitle(items, undefined), 'Fix the parser please');
  assert.equal(chatTitle(items, 'Original   request\nwith newline'), 'Original request with newline');
  assert.equal(chatTitle([], undefined), 'Chat session');
});

test('markdown export contains the whole visible session', () => {
  const md = renderChatMarkdown(meta, items);
  assert.match(md, /^# Fix the parser\n/);
  assert.match(md, /- \*\*Model:\*\* qwen\/qwen3-8b/);
  assert.match(md, /- \*\*Saved:\*\* 2026-12-18 14:32/);
  assert.match(md, /## You\n\nFix the parser please/);
  assert.match(md, /<summary>Thinking<\/summary>/);
  assert.match(md, /\*\*Tool `read_file`\*\* src\/parser\.ts _\(done\)_/);
  // Output containing ``` is wrapped in a longer fence so it cannot break the document.
  assert.match(md, /````text\nconst x = ```tricky```;\n````/);
  assert.match(md, /> \*\*Note:\*\* Context compacted/);
  // Consecutive assistant activity stays under one heading.
  assert.equal(md.match(/## Assistant/g)?.length, 1);
});

test('markdown export shows what a message quoted, above its question', () => {
  const md = renderChatMarkdown(meta, [
    { id: '1', type: 'assistant', text: 'Use a loop.\nOr recursion.', reasoning: '', streaming: false },
    { id: '2', type: 'user', text: 'Which is faster?', quote: { text: 'Use a loop.\nOr recursion.', from: 'assistant' } },
    { id: '3', type: 'assistant', text: 'The loop.', reasoning: '', streaming: false },
    { id: '4', type: 'user', text: '', quote: { text: 'The loop.', from: 'assistant' } },
    { id: '5', type: 'user', text: 'Again?', quote: { text: 'Which is faster?', from: 'user' } },
  ]);
  assert.match(md, /## You\n\n_Quoted from the reply:_\n\n> Use a loop\.\n> Or recursion\.\n\nWhich is faster\?\n/);
  // A quote sent without a question: just the quote.
  assert.match(md, /## You\n\n_Quoted from the reply:_\n\n> The loop\.\n\n## You/);
  assert.match(md, /_Quoted from your message:_\n\n> Which is faster\?\n\nAgain\?/);
});

test('json export round-trips and never contains secrets', () => {
  const json = renderChatJson(meta, items, { history: [{ role: 'user', content: 'Fix the parser please' }], summary: 'S', originalTask: 'Fix' });
  const data = JSON.parse(json);
  assert.equal(data.format, 'ai-code-buddy-chat');
  assert.equal(data.transcript.length, 5);
  assert.equal(data.conversation.messages[0].content, 'Fix the parser please');
  assert.equal(data.conversation.summary, 'S');
  assert.doesNotMatch(json, /apiKey|Bearer/i);
});
