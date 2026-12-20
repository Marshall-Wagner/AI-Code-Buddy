/**
 * Backups: one JSON file with the connections, model choices, prices, settings, the chat history (as it is
 * stored, so encrypted chats stay encrypted), the custom icon and, only when the user picks a passphrase, the
 * API keys (encrypted with it). Importing adds the backup to this installation.
 *
 * The format names no storage keys or setting prefixes, so a renamed version of the extension (with a new ID,
 * and therefore empty storage) can import a backup made by the old one.
 */
import * as vscode from 'vscode';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { HistoryStore } from './history';
import {
  checkPassphrase,
  createEncryption,
  EncryptionConfig,
  Envelope,
  HistoryCipher,
  HistoryLockedError,
  isEnvelope,
  unlockEncryption,
  WrongPassphraseError,
} from './historyCrypto';
import { ProfileData, ProfileStore } from './profiles';

export const BACKUP_FORMAT = 'ai-code-buddy-backup';
const KEYS_AAD = 'backup-api-keys';
/** Larger files are refused (a history of thousands of chats stays far below this). */
const MAX_BACKUP_BYTES = 512 * 1024 * 1024;

export interface BackupFile {
  format: typeof BACKUP_FORMAT;
  version: 1;
  /** ISO date and time. */
  created: string;
  source: { extension: string; version: string };
  /** User settings, without the prefix (e.g. "maxToolSteps", "autoApprove.commands"). */
  settings: Record<string, unknown>;
  data: ProfileData;
  /** The chat history's files by name, as stored. */
  history?: Record<string, string>;
  /** API keys by connection id, encrypted with the passphrase chosen at export. */
  apiKeys?: { config: EncryptionConfig; keys: Envelope };
  customIcon?: { ext: string; base64: string };
}

export interface BackupSummary {
  connections: number;
  chats: number;
  settings: number;
  apiKeys: boolean;
  encryptedChats: boolean;
}

// ---------------------------------------------------------------------------------------------------------
// Making and reading backups

export async function createBackup(
  src: {
    profiles: ProfileStore;
    history?: HistoryStore;
    settings: Record<string, unknown>;
    customIcon?: { ext: string; base64: string };
    source: { extension: string; version: string };
  },
  keysPassphrase?: string,
): Promise<BackupFile> {
  const backup: BackupFile = {
    format: BACKUP_FORMAT,
    version: 1,
    created: new Date().toISOString(),
    source: src.source,
    settings: src.settings,
    data: src.profiles.exportData(),
  };
  if (src.history) {
    const files = await src.history.exportFiles();
    if (Object.keys(files).length) backup.history = files;
  }
  if (keysPassphrase !== undefined) {
    const keys = await src.profiles.apiKeys();
    if (Object.keys(keys).length) {
      const { config, cipher } = await createEncryption(keysPassphrase);
      backup.apiKeys = { config, keys: cipher.encrypt(JSON.stringify(keys), KEYS_AAD) };
    }
  }
  if (src.customIcon) backup.customIcon = src.customIcon;
  return backup;
}

/** Checks a backup file; throws an error that says what is wrong. */
export function parseBackup(text: string): BackupFile {
  let v: Partial<BackupFile>;
  try {
    v = JSON.parse(text) as Partial<BackupFile>;
  } catch {
    throw new Error('it is not a backup file (not valid JSON).');
  }
  if (!v || typeof v !== 'object' || v.format !== BACKUP_FORMAT) throw new Error('it is not an AI Code Buddy backup.');
  if (v.version !== 1) throw new Error('it was made by a newer version of AI Code Buddy. Update the extension and try again.');
  const isRecord = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
  if (!isRecord(v.settings) || !isRecord(v.data)) throw new Error('the file is incomplete or damaged.');
  if (v.history !== undefined && (!isRecord(v.history) || Object.values(v.history).some((f) => typeof f !== 'string'))) {
    throw new Error('the chat history in it is damaged.');
  }
  if (v.apiKeys !== undefined && !(isRecord(v.apiKeys) && isConfig(v.apiKeys.config) && isEnvelope(v.apiKeys.keys))) {
    throw new Error('the API keys in it are damaged.');
  }
  if (v.customIcon !== undefined && !(isRecord(v.customIcon) && typeof v.customIcon.ext === 'string' && typeof v.customIcon.base64 === 'string')) {
    delete v.customIcon;
  }
  return v as BackupFile;
}

/** An encryption header with sane scrypt costs (a crafted file must not make the import hang). */
function isConfig(c: unknown): c is EncryptionConfig {
  const v = c as EncryptionConfig;
  const k = v?.kdf;
  return (
    !!v &&
    v.version === 1 &&
    typeof v.keyId === 'string' &&
    isEnvelope(v.wrapped) &&
    !!k &&
    k.name === 'scrypt' &&
    typeof k.salt === 'string' &&
    [k.N, k.r, k.p].every((n) => Number.isInteger(n) && n > 0) &&
    k.N <= 2 ** 20 &&
    k.r <= 16 &&
    k.p <= 4
  );
}

export function backupSummary(b: BackupFile): BackupSummary {
  const files = Object.keys(b.history ?? {});
  return {
    connections: Array.isArray(b.data.profiles) ? b.data.profiles.length : 0,
    chats: files.filter((n) => n.endsWith('.meta.json')).length,
    settings: Object.keys(b.settings).length,
    apiKeys: !!b.apiKeys,
    encryptedChats: files.includes('encryption.json'),
  };
}

/** The API keys in a backup; WrongPassphraseError for a wrong passphrase. */
export async function decryptBackupKeys(b: BackupFile, passphrase: string): Promise<Record<string, string>> {
  if (!b.apiKeys) return {};
  const cipher = await unlockEncryption(b.apiKeys.config, passphrase);
  const keys = JSON.parse(cipher.decrypt(b.apiKeys.keys, KEYS_AAD)) as Record<string, unknown>;
  return Object.fromEntries(Object.entries(keys).filter((e): e is [string, string] => typeof e[1] === 'string'));
}

/**
 * Adds the backup's chats to a history. An empty history simply gets the files (encrypted chats stay
 * encrypted with their passphrase). Otherwise each chat is read with the backup's key and saved with this
 * history's own (a chat already here is kept if it is as new or newer). `unlockBackup` is asked for the
 * backup's key when its chats are encrypted with another key; undefined skips the chats.
 */
export async function importHistory(
  dest: HistoryStore,
  files: Record<string, string>,
  unlockBackup: (config: EncryptionConfig) => Promise<HistoryCipher | undefined>,
): Promise<{ added: number; skipped: number; copied: boolean; cancelled?: boolean }> {
  if (!(await dest.hasContent())) return { added: await dest.importFiles(files), skipped: 0, copied: true };
  if (await dest.isLocked()) throw new HistoryLockedError();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ai-code-buddy-import-'));
  try {
    const src = new HistoryStore(tmp);
    await src.importFiles(files);
    const config = await src.encryptionConfig();
    if (config) {
      const cipher = dest.cipher?.keyId === config.keyId ? dest.cipher : await unlockBackup(config);
      if (!cipher) return { added: 0, skipped: 0, copied: false, cancelled: true };
      src.cipher = cipher;
    }
    let added = 0;
    let skipped = 0;
    for (const meta of await src.list()) {
      const data = await src.load<unknown>(meta.id).catch(() => undefined);
      const existing = await dest.meta(meta.id);
      if (data === undefined || (existing && existing.updated >= meta.updated)) {
        skipped++;
        continue;
      }
      await dest.save(meta, data);
      added++;
    }
    return { added, skipped, copied: false };
  } finally {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** User (global) values of the extension's settings, without the prefix. */
export function readUserSettings(section: string, keys: string[]): Record<string, unknown> {
  const c = vscode.workspace.getConfiguration(section);
  const out: Record<string, unknown> = {};
  for (const full of keys) {
    if (!full.startsWith(`${section}.`)) continue;
    const key = full.slice(section.length + 1);
    const value = c.inspect(key)?.globalValue;
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/** Writes a backup's settings to the user settings; settings this version doesn't have are skipped. */
export async function writeUserSettings(section: string, keys: string[], settings: Record<string, unknown>): Promise<number> {
  const declared = new Set(keys.filter((k) => k.startsWith(`${section}.`)).map((k) => k.slice(section.length + 1)));
  const c = vscode.workspace.getConfiguration(section);
  let n = 0;
  for (const [key, value] of Object.entries(settings)) {
    if (!declared.has(key) || value === undefined) continue;
    await c.update(key, value, vscode.ConfigurationTarget.Global);
    n++;
  }
  return n;
}

// ---------------------------------------------------------------------------------------------------------
// Commands

export interface BackupHost {
  profiles: ProfileStore;
  history(): HistoryStore | undefined;
  icons?: { exportCustom(): Promise<{ ext: string; base64: string } | undefined>; importCustom(image: { ext: string; base64: string }): Promise<boolean> };
  /** Settings section ("localAgent") and the full names of the declared settings. */
  section: string;
  settingKeys: string[];
  source: { extension: string; version: string };
  /** Brings the chat view up to date after an import. */
  afterImport(): Promise<void>;
  log: vscode.OutputChannel;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function describe(s: BackupSummary): string {
  return [
    plural(s.connections, 'connection'),
    plural(s.chats, 'chat') + (s.encryptedChats ? ' (encrypted)' : ''),
    plural(s.settings, 'setting'),
    s.apiKeys ? 'API keys (protected with a passphrase)' : 'no API keys',
  ].join(', ');
}

export async function exportBackupCommand(host: BackupHost): Promise<void> {
  try {
    let passphrase: string | undefined;
    if (Object.keys(await host.profiles.apiKeys()).length) {
      const choice = await vscode.window.showInformationMessage(
        'Include your API keys in the backup?',
        {
          modal: true,
          detail:
            'API keys are only included encrypted with a passphrase you choose now, and you need it to import them. Without them, you enter the keys again after importing.',
        },
        'Include API Keys',
        'Without API Keys',
      );
      if (!choice) return;
      if (choice === 'Include API Keys') {
        passphrase = await askNewPassphrase();
        if (passphrase === undefined) return;
      }
    }
    const date = new Date().toISOString().slice(0, 10);
    const target = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(path.join(os.homedir(), `ai-code-buddy-backup-${date}.json`)),
      filters: { 'AI Code Buddy backup': ['json'] },
      saveLabel: 'Export',
      title: 'Export AI Code Buddy backup',
    });
    if (!target) return;
    const backup = await createBackup(
      {
        profiles: host.profiles,
        history: host.history(),
        settings: readUserSettings(host.section, host.settingKeys),
        customIcon: await host.icons?.exportCustom(),
        source: host.source,
      },
      passphrase,
    );
    await fs.writeFile(target.fsPath, JSON.stringify(backup), 'utf8');
    host.log.appendLine(`[backup] exported to ${target.fsPath}`);
    void vscode.window.showInformationMessage(`Backup saved to ${target.fsPath}: ${describe(backupSummary(backup))}.`);
  } catch (e) {
    host.log.appendLine(`[backup] export failed: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
    void vscode.window.showErrorMessage(`The backup could not be saved: ${e instanceof Error ? e.message : String(e)}`);
  }
}

async function askNewPassphrase(): Promise<string | undefined> {
  const first = await vscode.window.showInputBox({
    title: 'Passphrase for the API keys in the backup',
    prompt: 'At least 8 characters. You need it to import the keys; it is not stored anywhere.',
    password: true,
    ignoreFocusOut: true,
    validateInput: (v) => {
      try {
        checkPassphrase(v);
        return undefined;
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      }
    },
  });
  if (first === undefined) return undefined;
  try {
    checkPassphrase(first);
  } catch (e) {
    void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
    return undefined;
  }
  const again = await vscode.window.showInputBox({ title: 'Enter the passphrase again', password: true, ignoreFocusOut: true });
  if (again === undefined) return undefined;
  if (again !== first) {
    void vscode.window.showErrorMessage('The passphrases are not the same. Nothing was exported.');
    return undefined;
  }
  return first;
}

/** Asks for a passphrase until `unlock` accepts it; undefined when the user gives up (Escape). */
async function askPassphrase<T>(title: string, prompt: string, unlock: (passphrase: string) => Promise<T>, tryFirst?: string): Promise<T | undefined> {
  if (tryFirst) {
    try {
      return await unlock(tryFirst);
    } catch (e) {
      if (!(e instanceof WrongPassphraseError)) throw e;
    }
  }
  for (let attempt = 0; attempt < 5; attempt++) {
    const p = await vscode.window.showInputBox({
      title,
      prompt: attempt ? 'That passphrase is not correct. Try again, or press Escape to skip.' : prompt,
      password: true,
      ignoreFocusOut: true,
    });
    if (!p) return undefined;
    try {
      return await unlock(p);
    } catch (e) {
      if (!(e instanceof WrongPassphraseError)) throw e;
    }
  }
  return undefined;
}

export async function importBackupCommand(host: BackupHost): Promise<void> {
  const picked = await vscode.window.showOpenDialog({
    canSelectMany: false,
    canSelectFiles: true,
    canSelectFolders: false,
    filters: { 'AI Code Buddy backup': ['json'] },
    openLabel: 'Import',
    title: 'Import AI Code Buddy backup',
  });
  const file = picked?.[0]?.fsPath;
  if (!file) return;
  let backup: BackupFile;
  try {
    const st = await fs.stat(file);
    if (st.size > MAX_BACKUP_BYTES) throw new Error('the file is too large to be a backup.');
    backup = parseBackup(await fs.readFile(file, 'utf8'));
  } catch (e) {
    void vscode.window.showErrorMessage(`This file can't be imported: ${e instanceof Error ? e.message : String(e)}`);
    return;
  }
  const summary = backupSummary(backup);
  const store = host.history();
  try {
    if (summary.chats && store && (await store.hasContent()) && (await store.isLocked())) {
      void vscode.window.showWarningMessage('Your chat history is locked. Unlock it in the chat view with your passphrase, then import the backup again.');
      return;
    }
    const when = new Date(backup.created);
    const confirm = await vscode.window.showWarningMessage(
      `Import the backup from ${Number.isNaN(when.getTime()) ? 'an unknown date' : when.toLocaleString()}?`,
      {
        modal: true,
        detail:
          `It contains ${describe(summary)}.\n\n` +
          'Connections are added (one with the same ID is replaced), the model choices and settings in the backup replace yours, and the chats are added to your history.',
      },
      'Import',
    );
    if (confirm !== 'Import') return;

    // API keys first: the passphrase entered for them is tried on encrypted chats too.
    let keys: Record<string, string> = {};
    let lastPassphrase: string | undefined;
    if (backup.apiKeys) {
      keys =
        (await askPassphrase('Passphrase of the API keys in the backup', 'The one chosen when the backup was exported. Press Escape to import without the keys.', async (p) => {
          const k = await decryptBackupKeys(backup, p);
          lastPassphrase = p;
          return k;
        })) ?? {};
    }
    let chats: { added: number; skipped: number; copied: boolean; cancelled?: boolean } = { added: 0, skipped: 0, copied: false };
    if (store && backup.history) {
      chats = await importHistory(store, backup.history, (config) =>
        askPassphrase(
          'Passphrase of the chats in the backup',
          'The chats in this backup are encrypted. Enter the passphrase of that chat history, or press Escape to skip the chats.',
          (p) => unlockEncryption(config, p),
          lastPassphrase,
        ),
      );
    }
    const connections = await host.profiles.importData(backup.data);
    let keyCount = 0;
    for (const [id, key] of Object.entries(keys)) {
      if (!host.profiles.get(id)) continue;
      await host.profiles.setApiKey(id, key);
      keyCount++;
    }
    const settings = await writeUserSettings(host.section, host.settingKeys, backup.settings);
    if (backup.customIcon && host.icons) await host.icons.importCustom(backup.customIcon);
    await host.afterImport();

    const parts = [plural(connections, 'connection'), plural(settings, 'setting')];
    if (backup.apiKeys) parts.push(keyCount ? plural(keyCount, 'API key') : 'no API keys (skipped)');
    if (chats.cancelled) parts.push('no chats (skipped)');
    else parts.push(plural(chats.added, 'chat') + (chats.skipped ? ` (${chats.skipped} already here)` : ''));
    host.log.appendLine(`[backup] imported ${file}: ${parts.join(', ')}`);
    const lockedNow = chats.copied && summary.encryptedChats;
    void vscode.window.showInformationMessage(
      `Imported ${parts.join(', ')}.` + (lockedNow ? ' The chats are encrypted: unlock them in the chat view with their passphrase.' : ''),
    );
  } catch (e) {
    host.log.appendLine(`[backup] import failed: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
    const msg = e instanceof HistoryLockedError ? 'your chat history is locked. Unlock it in the chat view, then try again.' : e instanceof Error ? e.message : String(e);
    void vscode.window.showErrorMessage(`The backup could not be imported completely: ${msg}`);
  }
}
