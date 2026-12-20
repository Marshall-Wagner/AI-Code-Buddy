/**
 * Backups: export from one installation and import into another (as after renaming the extension, when the
 * new one starts with empty storage), with encrypted chats, API keys and merging into existing data.
 */
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import Module from 'node:module';
import * as mock from './vscodeMock';

const M = Module as unknown as { _resolveFilename: (this: unknown, request: string, ...rest: unknown[]) => string };
const originalResolve = M._resolveFilename;
M._resolveFilename = function (this: unknown, request: string, ...rest: unknown[]) {
  if (request === 'vscode') return require.resolve('./vscodeMock');
  return originalResolve.call(this, request, ...rest);
};
const backupModule = require('../backup') as typeof import('../backup');
const { exportBackupCommand, importBackupCommand, parseBackup, backupSummary } = backupModule;
const { ProfileStore } = require('../profiles') as typeof import('../profiles');
const { HistoryStore } = require('../history') as typeof import('../history');
const { createEncryption, unlockEncryption } = require('../historyCrypto') as typeof import('../historyCrypto');

const SETTING_KEYS = Object.keys(
  JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8')).contributes.configuration.properties as Record<string, unknown>,
);
const SECTION = SETTING_KEYS[0].split('.')[0];

function tmpDir(name: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `acb-${name}-`));
}

/** One installation: its own state, secrets, history folder and icon. */
function install(historyDir = tmpDir('hist')) {
  const state = new mock.MemoryMemento();
  const secrets = new mock.MemorySecrets();
  const profiles = new ProfileStore(state as any, secrets as any);
  const history = new HistoryStore(historyDir);
  const icon: { image?: { ext: string; base64: string } } = {};
  let refreshed = 0;
  const log: string[] = [];
  const host = {
    profiles,
    history: () => history,
    icons: {
      exportCustom: async () => icon.image,
      importCustom: async (img: { ext: string; base64: string }) => {
        icon.image = img;
        return true;
      },
    },
    section: SECTION,
    settingKeys: SETTING_KEYS,
    source: { extension: 'local.local-ai-agent', version: '0.9.0' },
    afterImport: async () => {
      refreshed++;
    },
    log: { appendLine: (s: string) => log.push(s) } as any,
  };
  return { state, secrets, profiles, history, icon, host, log, refreshes: () => refreshed };
}

function meta(id: string, title: string, updated: number) {
  return { version: 1 as const, id, title, created: updated - 1000, updated, messages: 1 };
}

beforeEach(() => {
  for (const k of Object.keys(mock.settings)) delete mock.settings[k];
  for (const k of Object.keys(mock.workspaceSettings)) delete mock.workspaceSettings[k];
  for (const q of [mock.answers.input, mock.answers.message, mock.answers.shown, mock.answers.save, mock.answers.open]) q.length = 0;
});

test('backup: everything moves to a fresh installation, API keys only encrypted with a passphrase', async () => {
  const from = install();
  await from.profiles.upsert({ id: 'p1', name: 'DeepSeek', kind: 'openai', baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat' });
  await from.profiles.upsert({ id: 'p2', name: 'LM Studio (192.168.1.50)', kind: 'lmstudio', baseUrl: 'http://192.168.1.50:1234/v1' });
  await from.profiles.remove('lmstudio-local'); // the built-in placeholder (the app replaces it the same way)
  await from.profiles.setActive('p1');
  await from.profiles.setApiKey('p1', 'sk-secret-deepseek-123');
  await from.profiles.setModelSetup({ act: { profileId: 'p1', model: 'deepseek-chat' }, separatePlan: false, fallbackEnabled: false, fallbackAfter: 3 });
  await from.profiles.setOnboarded(true);
  await from.profiles.setPrice('p1', 'deepseek-chat', { input: 2, output: 8, currency: 'CNY' });
  await from.profiles.setPriceAsked('p1', 'deepseek-chat');
  await from.profiles.setLearnedContext('p2', 'qwen3', 32768);
  await from.history.save(meta('chat-a', 'Fix the parser', 2000), { version: 1, history: [], items: [] });
  await from.history.save(meta('chat-b', 'Write the tests', 3000), { version: 1, history: [], items: [] });
  from.icon.image = { ext: '.svg', base64: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64') };
  mock.settings[`${SECTION}.maxToolSteps`] = 0;
  mock.settings[`${SECTION}.costCurrency`] = 'CNY';
  mock.settings[`${SECTION}.notASetting`] = 'ignored';

  // Export: include the API keys, protected with a passphrase.
  const file = path.join(tmpDir('out'), 'backup.json');
  mock.answers.message.push('Include API Keys');
  mock.answers.input.push('correct horse battery', 'correct horse battery');
  mock.answers.save.push(mock.Uri.file(file));
  await exportBackupCommand(from.host as any);
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(!text.includes('sk-secret-deepseek-123'), 'the API key is not in the file in plain text');
  const backup = parseBackup(text);
  assert.deepEqual(backupSummary(backup), { connections: 2, chats: 2, settings: 2, apiKeys: true, encryptedChats: false });
  assert.deepEqual(backup.settings, { maxToolSteps: 0, costCurrency: 'CNY' }, 'only declared settings, without the prefix');
  assert.match(mock.answers.shown.at(-1)!, /Backup saved to .*2 connections, 2 chats, 2 settings, API keys/);

  // Import into an empty installation (a renamed extension starts like this).
  for (const k of Object.keys(mock.settings)) delete mock.settings[k];
  const to = install();
  mock.answers.open.push([mock.Uri.file(file)]);
  mock.answers.message.push('Import');
  mock.answers.input.push('wrong passphrase!', 'correct horse battery');
  await importBackupCommand(to.host as any);
  assert.deepEqual(
    to.profiles.list().map((p) => p.name),
    ['DeepSeek', 'LM Studio (192.168.1.50)'],
  );
  assert.equal(to.profiles.active().id, 'p1');
  assert.equal(await to.profiles.apiKey('p1'), 'sk-secret-deepseek-123');
  assert.equal(to.profiles.modelSetup().act?.model, 'deepseek-chat');
  assert.ok(to.profiles.onboarded());
  assert.deepEqual(to.profiles.price('p1', 'deepseek-chat'), { input: 2, output: 8, currency: 'CNY' });
  assert.ok(to.profiles.priceAsked('p1', 'deepseek-chat'));
  assert.equal(to.profiles.learnedContext('p2', 'qwen3'), 32768);
  assert.deepEqual(
    (await to.history.list()).map((m) => m.title),
    ['Write the tests', 'Fix the parser'],
  );
  assert.ok(await to.history.load('chat-a'));
  assert.equal(mock.settings[`${SECTION}.maxToolSteps`], 0);
  assert.equal(mock.settings[`${SECTION}.costCurrency`], 'CNY');
  assert.equal(to.icon.image?.ext, '.svg');
  assert.equal(to.refreshes(), 1, 'the chat view is brought up to date');
  assert.match(mock.answers.shown.at(-1)!, /Imported 2 connections, 2 settings, 1 API key, 2 chats\./);
});

test('backup: encrypted chats are copied as they are into an empty history, and added with their passphrase to one with chats', async () => {
  const from = install();
  const { config, cipher } = await createEncryption('history passphrase');
  await from.history.writeEncryptionConfig(config);
  from.history.cipher = cipher;
  await from.history.save(meta('secret-1', 'Private plans', 5000), { version: 1, history: [], items: [] });
  await from.history.save(meta('shared-1', 'Newer here', 4000), { version: 1, history: [], items: [] });
  const file = path.join(tmpDir('out'), 'backup.json');
  mock.answers.save.push(mock.Uri.file(file)); // no API keys saved, so no question about them
  await exportBackupCommand(from.host as any);
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(!text.includes('Private plans'), 'encrypted chat titles stay encrypted in the backup');
  assert.equal(backupSummary(parseBackup(text)).encryptedChats, true);

  // Empty history: the files are copied, still encrypted; the same passphrase opens them.
  const fresh = install();
  mock.answers.open.push([mock.Uri.file(file)]);
  mock.answers.message.push('Import');
  await importBackupCommand(fresh.host as any);
  assert.match(mock.answers.shown.at(-1)!, /The chats are encrypted: unlock them/);
  assert.equal(await fresh.history.isLocked(), true);
  fresh.history.cipher = await unlockEncryption((await fresh.history.encryptionConfig())!, 'history passphrase');
  assert.deepEqual(
    (await fresh.history.list()).map((m) => m.title),
    ['Private plans', 'Newer here'],
  );

  // A plain history with chats: the backup's chats are decrypted with its passphrase and added; a chat that
  // is newer here is kept.
  const busy = install();
  await busy.history.save(meta('mine-1', 'My own chat', 1000), { version: 1, history: [], items: [] });
  await busy.history.save(meta('shared-1', 'Newer here (edited)', 9000), { version: 1, history: [], items: [] });
  mock.answers.open.push([mock.Uri.file(file)]);
  mock.answers.message.push('Import');
  mock.answers.input.push('not it at all', 'history passphrase');
  await importBackupCommand(busy.host as any);
  assert.deepEqual(
    (await busy.history.list()).map((m) => m.title),
    ['Newer here (edited)', 'Private plans', 'My own chat'],
  );
  const raw = JSON.parse(fs.readFileSync(path.join(busy.history.dir, 'secret-1.meta.json'), 'utf8'));
  assert.equal(raw.title, 'Private plans', 'saved in the form of this history (plain here)');
  assert.match(mock.answers.shown.at(-1)!, /1 chat \(1 already here\)/);

  // A history that is encrypted and locked in this window: nothing is imported until it is unlocked.
  const locked = install();
  const other = await createEncryption('another passphrase');
  await locked.history.writeEncryptionConfig(other.config);
  mock.answers.open.push([mock.Uri.file(file)]);
  await importBackupCommand(locked.host as any);
  assert.match(mock.answers.shown.at(-1)!, /history is locked/);
  assert.deepEqual(await locked.history.list(), []);
});

test('backup: without a passphrase the API keys stay out; Escape at import skips them; connections are merged', async () => {
  const from = install();
  await from.profiles.upsert({ id: 'p1', name: 'OpenAI', kind: 'openai', baseUrl: 'https://api.openai.com/v1' });
  await from.profiles.remove('lmstudio-local');
  await from.profiles.setApiKey('p1', 'sk-openai');
  const plainFile = path.join(tmpDir('out'), 'plain.json');
  mock.answers.message.push('Without API Keys');
  mock.answers.save.push(mock.Uri.file(plainFile));
  await exportBackupCommand(from.host as any);
  assert.equal(parseBackup(fs.readFileSync(plainFile, 'utf8')).apiKeys, undefined);

  const keyFile = path.join(tmpDir('out'), 'keys.json');
  mock.answers.message.push('Include API Keys');
  mock.answers.input.push('correct horse battery', 'correct horse battery');
  mock.answers.save.push(mock.Uri.file(keyFile));
  await exportBackupCommand(from.host as any);

  // The target already has a connection of its own: it stays, the backup's is added.
  const to = install();
  await to.profiles.upsert({ id: 'mine', name: 'Z.ai', kind: 'openai', baseUrl: 'https://api.z.ai/api/paas/v4' });
  await to.profiles.remove('lmstudio-local');
  mock.answers.open.push([mock.Uri.file(keyFile)]);
  mock.answers.message.push('Import');
  mock.answers.input.push(undefined); // Escape at the passphrase
  await importBackupCommand(to.host as any);
  assert.deepEqual(
    to.profiles.list().map((p) => p.id),
    ['mine', 'p1'],
  );
  assert.equal(await to.profiles.apiKey('p1'), undefined);
  assert.match(mock.answers.shown.at(-1)!, /no API keys \(skipped\)/);

  // Cancelling the confirmation imports nothing.
  const untouched = install();
  mock.answers.open.push([mock.Uri.file(keyFile)]);
  mock.answers.message.push(undefined);
  await importBackupCommand(untouched.host as any);
  assert.ok(untouched.profiles.onlyPlaceholder());
});

test('backup: files that are not backups, from a newer version, or damaged are refused with a reason', async () => {
  const good = { format: 'ai-code-buddy-backup', version: 1, created: new Date().toISOString(), source: {}, settings: {}, data: {} };
  assert.throws(() => parseBackup('not json'), /not valid JSON/);
  assert.throws(() => parseBackup('{"format":"something-else"}'), /not an AI Code Buddy backup/);
  assert.throws(() => parseBackup(JSON.stringify({ ...good, version: 2 })), /newer version/);
  assert.throws(() => parseBackup(JSON.stringify({ ...good, data: undefined })), /incomplete or damaged/);
  assert.throws(() => parseBackup(JSON.stringify({ ...good, history: { 'a.json': 5 } })), /chat history in it is damaged/);
  assert.throws(() => parseBackup(JSON.stringify({ ...good, apiKeys: { config: {}, keys: {} } })), /API keys in it are damaged/);
  // A crafted encryption header with an absurd scrypt cost is refused instead of hanging the import.
  const { config } = await createEncryption('some passphrase');
  const keys = { enc: 1, keyId: 'x', iv: 'a', tag: 'b', data: 'c' };
  assert.throws(() => parseBackup(JSON.stringify({ ...good, apiKeys: { config: { ...config, kdf: { ...config.kdf, N: 2 ** 30 } }, keys } })), /damaged/);
  assert.ok(parseBackup(JSON.stringify({ ...good, apiKeys: { config, keys } })).apiKeys);

  // History file names from a backup cannot point outside the history folder.
  const h = install();
  const n = await h.history.importFiles({ '../evil.json': '{}', 'ok-1.meta.json': JSON.stringify(meta('ok-1', 'Fine', 1)), 'pending-open.json': '{}' });
  assert.equal(n, 1);
  assert.deepEqual(fs.readdirSync(h.history.dir).sort(), ['ok-1.meta.json']);

  const junk = path.join(tmpDir('out'), 'junk.json');
  fs.writeFileSync(junk, '{"hello": 1}');
  mock.answers.open.push([mock.Uri.file(junk)]);
  await importBackupCommand(h.host as any);
  assert.match(mock.answers.shown.at(-1)!, /can't be imported: it is not an AI Code Buddy backup/);
});

test('version 1.0: settings saved under the old names are copied to the new ones; a project\'s are copied only when the user agrees', async () => {
  const settingsModule = require('../settings') as typeof import('../settings');
  const { migrateFromLegacy } = require('../extension') as typeof import('../extension');
  const context = { globalState: new mock.MemoryMemento(), workspaceState: new mock.MemoryMemento() } as any;
  const log: string[] = [];
  mock.settings['localAgent.maxToolSteps'] = 0;
  mock.settings['localAgent.costCurrency'] = 'JPY';
  mock.settings['aiCodeBuddy.costCurrency'] = 'EUR'; // already set under the new name: kept
  mock.settings['localAgent.notASetting'] = 1;
  mock.workspaceSettings['localAgent.customInstructions'] = 'Use tabs in this project.';
  mock.answers.message.push('Copy Settings');
  await migrateFromLegacy(context, { appendLine: (s: string) => log.push(s) } as any, SETTING_KEYS);
  assert.equal(mock.settings['aiCodeBuddy.maxToolSteps'], 0);
  assert.equal(mock.settings['aiCodeBuddy.costCurrency'], 'EUR');
  assert.equal(mock.settings['aiCodeBuddy.notASetting'], undefined);
  assert.equal(mock.settings['localAgent.maxToolSteps'], 0, 'the old values stay for older versions');
  assert.match(log.join('\n'), /Copied 1 of your settings/);
  assert.match(mock.answers.shown.at(-1)!, /This project's settings use the names from before AI Code Buddy 1\.0/);
  assert.equal(mock.workspaceSettings['aiCodeBuddy.customInstructions'], 'Use tabs in this project.');
  assert.equal(settingsModule.getSettings().customInstructions, 'Use tabs in this project.');

  // Once is enough: no second copy, no second question.
  mock.settings['localAgent.maxToolSteps'] = 7;
  const shown = mock.answers.shown.length;
  await migrateFromLegacy(context, { appendLine: () => undefined } as any, SETTING_KEYS);
  assert.equal(mock.settings['aiCodeBuddy.maxToolSteps'], 0);
  assert.equal(mock.answers.shown.length, shown);

  // "Don't Copy" in another project leaves its settings file alone; untrusted folders are not asked at all.
  const other = { globalState: context.globalState, workspaceState: new mock.MemoryMemento() } as any;
  delete mock.workspaceSettings['aiCodeBuddy.customInstructions'];
  mock.answers.message.push("Don't Copy");
  await migrateFromLegacy(other, { appendLine: () => undefined } as any, SETTING_KEYS);
  assert.equal(mock.workspaceSettings['aiCodeBuddy.customInstructions'], undefined);
  mock.workspace.isTrusted = false;
  const third = { globalState: context.globalState, workspaceState: new mock.MemoryMemento() } as any;
  const before = mock.answers.shown.length;
  await migrateFromLegacy(third, { appendLine: () => undefined } as any, SETTING_KEYS);
  assert.equal(mock.answers.shown.length, before);
  mock.workspace.isTrusted = true;
});
