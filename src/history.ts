/**
 * Chat history: every chat is kept as two files in the extension's global storage,
 * `<id>.meta.json` (title, dates, workspace: small, read to build the list) and `<id>.json` (the full
 * session). One pair of files per chat means several VS Code windows never overwrite each other's history.
 */
import * as fs from 'fs/promises';
import * as path from 'path';
import { EncryptionConfig, HistoryCipher, HistoryLockedError, isEnvelope } from './historyCrypto';
import { ChatUsage } from './pricing';

export interface HistoryWorkspace {
  name?: string;
  /** Folder URIs, as strings. */
  folders: string[];
  /** The saved .code-workspace file (URI string), when the window had one. */
  file?: string;
  /** Path to show: the workspace file or the first folder. */
  path?: string;
}

export interface HistoryMeta {
  version: 1;
  id: string;
  title: string;
  created: number;
  updated: number;
  workspace?: HistoryWorkspace;
  model?: string;
  profileName?: string;
  /** Number of user messages. */
  messages: number;
  /** Prompt size at the last save. */
  tokens?: number;
  /** Tokens per model, so the list can show the chat's cost with the current prices. */
  costUsage?: ChatUsage;
}

/** A request, from another window, to resume a chat once its workspace is open. */
export interface PendingOpen {
  id: string;
  /** URI string of the folder or workspace file being opened. */
  target: string;
  at: number;
}

const ID = /^[A-Za-z0-9_-]{1,80}$/;
const PENDING_FILE = 'pending-open.json';
const ENCRYPTION_FILE = 'encryption.json';
/** A lock file older than this was left by a window that crashed while saving. */
const STALE_LOCK_MS = 15_000;
/** How long a new window has to pick up an "Open workspace" request (VS Code can take a while to start). */
const PENDING_MAX_AGE_MS = 5 * 60_000;

export function newHistoryId(now = Date.now()): string {
  return `${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function isHistoryId(id: unknown): id is string {
  return typeof id === 'string' && ID.test(id);
}

export class HistoryStore {
  /** The unlocked data key when the history is encrypted (see historyCrypto). */
  cipher?: HistoryCipher;

  constructor(readonly dir: string) {}

  private metaPath(id: string): string {
    if (!isHistoryId(id)) throw new Error('Invalid chat id.');
    return path.join(this.dir, `${id}.meta.json`);
  }

  private dataPath(id: string): string {
    if (!isHistoryId(id)) throw new Error('Invalid chat id.');
    return path.join(this.dir, `${id}.json`);
  }

  // ---------------------------------------------------------------------------------------------
  // Encryption

  /** The encryption settings stored with the history (shared by all windows), if it is encrypted. */
  async encryptionConfig(): Promise<EncryptionConfig | undefined> {
    try {
      const c = JSON.parse(await fs.readFile(path.join(this.dir, ENCRYPTION_FILE), 'utf8')) as EncryptionConfig;
      return c && c.version === 1 && typeof c.keyId === 'string' && isEnvelope(c.wrapped) ? c : undefined;
    } catch {
      return undefined;
    }
  }

  async writeEncryptionConfig(config: EncryptionConfig): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true });
    await writeAtomic(path.join(this.dir, ENCRYPTION_FILE), JSON.stringify(config));
  }

  async removeEncryptionConfig(): Promise<void> {
    await fs.rm(path.join(this.dir, ENCRYPTION_FILE), { force: true });
  }

  /** The history is encrypted and this store has no (matching) key. */
  async isLocked(): Promise<boolean> {
    const config = await this.encryptionConfig();
    return !!config && this.cipher?.keyId !== config.keyId;
  }

  /**
   * The key to write with (undefined = plain text), checked under the chat's lock: an encrypted history
   * needs the key (another window may have turned encryption on), a history being decrypted is written in
   * plain text, and a key is dropped once encryption was turned off (possibly in another window).
   */
  private async writeKey(): Promise<HistoryCipher | undefined> {
    const config = await this.encryptionConfig();
    if (!config) {
      this.cipher = undefined;
      return undefined;
    }
    if (config.state === 'decrypting') return undefined;
    if (this.cipher?.keyId !== config.keyId) throw new HistoryLockedError();
    return this.cipher;
  }

  private encode(id: string, part: 'meta' | 'data', value: unknown, cipher: HistoryCipher | undefined): string {
    const text = JSON.stringify(value);
    return cipher ? JSON.stringify(cipher.encrypt(text, `${id}:${part}`)) : text;
  }

  /**
   * Reads a chat file. While the history is encrypted a plain-text file is refused (it was put there, or
   * edited, by something else), except chats that could not be encrypted and the decrypting phase.
   */
  private decode<T>(id: string, part: 'meta' | 'data', raw: string, cipher: HistoryCipher | undefined, config: EncryptionConfig | undefined): T {
    const v = JSON.parse(raw);
    if (!isEnvelope(v)) {
      if (config && config.state !== 'decrypting' && !config.plainIds?.includes(id)) {
        throw new Error('A chat file is not encrypted although the history is: it was changed outside the extension.');
      }
      return v as T;
    }
    if (!cipher) throw new HistoryLockedError();
    return JSON.parse(cipher.decrypt(v, `${id}:${part}`)) as T;
  }

  /** The chat files on disk: [id, part, file name]. */
  private async chatFiles(): Promise<Array<[string, 'meta' | 'data', string]>> {
    let names: string[];
    try {
      names = await fs.readdir(this.dir);
    } catch {
      return [];
    }
    const out: Array<[string, 'meta' | 'data', string]> = [];
    for (const n of names) {
      if (n.endsWith('.meta.json')) out.push([n.slice(0, -'.meta.json'.length), 'meta', n]);
      else if (n.endsWith('.json') && n !== ENCRYPTION_FILE && n !== PENDING_FILE) out.push([n.slice(0, -'.json'.length), 'data', n]);
    }
    return out.filter(([id]) => isHistoryId(id));
  }

  /**
   * Rewrites every chat with another key (`to` undefined = plain text), to turn encryption on or off. Each
   * chat is rewritten under its lock, so a save from another window cannot slip in between; a file that
   * fails (for example held by a virus scanner) is tried again. Returns how many files were rewritten and
   * the chats that still failed. Plain files are always accepted here (they are what is being converted).
   */
  async reencryptAll(from: HistoryCipher | undefined, to: HistoryCipher | undefined): Promise<{ done: number; failedIds: string[] }> {
    const byId = new Map<string, Array<['meta' | 'data', string]>>();
    for (const [id, part, name] of await this.chatFiles()) byId.set(id, [...(byId.get(id) ?? []), [part, name]]);
    let done = 0;
    const failedIds: string[] = [];
    for (const [id, files] of byId) {
      let ok = false;
      for (let attempt = 0; attempt < 3 && !ok; attempt++) {
        if (attempt) await new Promise((r) => setTimeout(r, 250 * attempt));
        try {
          done += await this.withLock(id, async () => {
            let n = 0;
            for (const [part, name] of files) {
              const file = path.join(this.dir, name);
              const raw = await fs.readFile(file, 'utf8').catch((e: NodeJS.ErrnoException) => {
                if (e.code === 'ENOENT') return undefined; // deleted meanwhile
                throw e;
              });
              if (raw === undefined) continue;
              const v = JSON.parse(raw);
              // Already in the target form (e.g. a second pass): nothing to do.
              if (to ? isEnvelope(v) && v.keyId === to.keyId : !isEnvelope(v)) continue;
              const value = this.decode<unknown>(id, part, raw, from, undefined);
              await writeAtomic(file, this.encode(id, part, value, to));
              n++;
            }
            return n;
          });
          ok = true;
        } catch {
          // tried again below
        }
      }
      if (!ok) failedIds.push(id);
    }
    this.cipher = to;
    return { done, failedIds };
  }

  /** There is at least one chat file, or the history is encrypted. */
  async hasContent(): Promise<boolean> {
    return (await this.chatFiles()).length > 0 || !!(await this.encryptionConfig());
  }

  /**
   * The history's files as they are on disk (encrypted ones stay encrypted), for a backup: the chats and the
   * encryption settings, without lock or temporary files.
   */
  async exportFiles(): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const [, , name] of await this.chatFiles()) {
      const raw = await fs.readFile(path.join(this.dir, name), 'utf8').catch(() => undefined);
      if (raw !== undefined) out[name] = raw;
    }
    const config = await this.encryptionConfig();
    if (config) out[ENCRYPTION_FILE] = JSON.stringify(config);
    return out;
  }

  /**
   * Writes files from a backup as they are. Only names a history can contain are accepted. Used for an empty
   * history; to add chats to one that has some, read the backup with its own store and save() each chat.
   */
  async importFiles(files: Record<string, string>): Promise<number> {
    await fs.mkdir(this.dir, { recursive: true });
    let chats = 0;
    for (const [name, text] of Object.entries(files)) {
      if (typeof text !== 'string') continue;
      const id = name.endsWith('.meta.json') ? name.slice(0, -'.meta.json'.length) : name.endsWith('.json') ? name.slice(0, -'.json'.length) : '';
      if (name !== ENCRYPTION_FILE && (!isHistoryId(id) || name === PENDING_FILE)) continue;
      await writeAtomic(path.join(this.dir, name), text);
      if (name.endsWith('.meta.json')) chats++;
    }
    return chats;
  }

  /** Deletes every chat and the encryption settings (for a forgotten passphrase). */
  async deleteAll(): Promise<number> {
    const files = await this.chatFiles();
    for (const [, , name] of files) await fs.rm(path.join(this.dir, name), { force: true });
    await this.removeEncryptionConfig();
    await fs.rm(path.join(this.dir, PENDING_FILE), { force: true });
    return files.filter(([, part]) => part === 'meta').length;
  }

  // ---------------------------------------------------------------------------------------------
  // Chats

  /** All saved chats this window can read, newest first. Unreadable (or locked) entries are skipped. */
  async list(): Promise<HistoryMeta[]> {
    const config = await this.encryptionConfig();
    const files = (await this.chatFiles()).filter(([, part]) => part === 'meta');
    const metas = await Promise.all(
      files.map(async ([id, , name]) => {
        try {
          const m = this.decode<HistoryMeta>(id, 'meta', await fs.readFile(path.join(this.dir, name), 'utf8'), this.cipher, config);
          return m && m.version === 1 && m.id === id ? m : undefined;
        } catch {
          return undefined;
        }
      }),
    );
    return metas.filter((m): m is HistoryMeta => !!m).sort((a, b) => b.updated - a.updated);
  }

  async meta(id: string): Promise<HistoryMeta | undefined> {
    let raw: string;
    try {
      raw = await fs.readFile(this.metaPath(id), 'utf8');
    } catch {
      return undefined;
    }
    try {
      return this.decode<HistoryMeta>(id, 'meta', raw, this.cipher, await this.encryptionConfig());
    } catch (e) {
      // Locked: the caller must not treat the chat as missing (and overwrite it).
      if (e instanceof HistoryLockedError) throw e;
      return undefined;
    }
  }

  /** The saved session; undefined when missing or damaged, HistoryLockedError when encrypted and locked. */
  async load<T>(id: string): Promise<T | undefined> {
    let raw: string;
    try {
      raw = await fs.readFile(this.dataPath(id), 'utf8');
    } catch {
      return undefined;
    }
    try {
      return this.decode<T>(id, 'data', raw, this.cipher, await this.encryptionConfig());
    } catch (e) {
      if (e instanceof HistoryLockedError) throw e;
      return undefined;
    }
  }

  /** Writes the session first and the list entry last, so the list never points at a missing session. */
  async save(meta: HistoryMeta, data: unknown): Promise<void> {
    await this.withLock(meta.id, () => this.writeChat(meta, data));
  }

  /** The write itself; the caller holds the chat's lock. */
  private async writeChat(meta: HistoryMeta, data: unknown): Promise<void> {
    const key = await this.writeKey();
    await writeAtomic(this.dataPath(meta.id), this.encode(meta.id, 'data', data, key));
    await writeAtomic(this.metaPath(meta.id), this.encode(meta.id, 'meta', meta, key));
  }

  /**
   * Saves only if nobody else saved this chat since `base` (the `updated` value this window last loaded
   * or wrote). The check and the write happen under a lock file, so two windows cannot both pass the
   * check. Returns "conflict" when another window got there first.
   */
  async saveIfCurrent(meta: HistoryMeta, data: unknown, base: number | undefined): Promise<'saved' | 'conflict'> {
    return this.withLock(meta.id, async () => {
      const stored = await this.meta(meta.id);
      if (stored && (base === undefined || stored.updated > base)) return 'conflict';
      await this.writeChat(meta, data);
      return 'saved';
    });
  }

  private async withLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
    if (!isHistoryId(id)) throw new Error('Invalid chat id.');
    await fs.mkdir(this.dir, { recursive: true });
    const lock = path.join(this.dir, `${id}.lock`);
    for (let attempt = 0; ; attempt++) {
      try {
        await (await fs.open(lock, 'wx')).close();
        break;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
        // A lock left behind by a window that crashed while saving. Two windows may find it at once, so it
        // is moved aside (only one rename succeeds) and checked again: a lock that turns out to be fresh
        // (taken meanwhile by a third window) is put back.
        const st = await fs.stat(lock).catch(() => undefined);
        if (st && Date.now() - st.mtimeMs > STALE_LOCK_MS) {
          const aside = `${lock}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.stale`;
          if (await fs.rename(lock, aside).then(() => true, () => false)) {
            const moved = await fs.stat(aside).catch(() => undefined);
            if (moved && Date.now() - moved.mtimeMs <= STALE_LOCK_MS) await fs.rename(aside, lock).catch(() => undefined);
            else await fs.rm(aside, { force: true });
          }
          continue;
        }
        if (attempt >= 200) throw new Error('The chat history is busy in another window. Try again.');
        await new Promise((r) => setTimeout(r, 25));
      }
    }
    try {
      return await fn();
    } finally {
      await fs.rm(lock, { force: true });
    }
  }

  async remove(id: string): Promise<void> {
    await this.withLock(id, async () => {
      await fs.rm(this.metaPath(id), { force: true });
      await fs.rm(this.dataPath(id), { force: true });
    });
  }

  /** Deletes every chat except `keep`. Returns how many were deleted. */
  async clear(keep?: string): Promise<number> {
    const all = await this.list();
    let n = 0;
    for (const m of all) {
      if (m.id === keep) continue;
      await this.remove(m.id);
      n++;
    }
    return n;
  }

  /** Keeps the newest `max` chats (and `keep`, the chat in use). */
  async prune(max: number, keep?: string): Promise<void> {
    const all = await this.list();
    const extra = all.filter((m) => m.id !== keep).slice(Math.max(0, max - (keep ? 1 : 0)));
    for (const m of extra) await this.remove(m.id);
  }

  async setPendingOpen(p: PendingOpen): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true });
    await writeAtomic(path.join(this.dir, PENDING_FILE), JSON.stringify(p));
  }

  /** Returns and deletes the pending request when `matches` accepts it; stale requests (over 5 minutes) are dropped. */
  async takePendingOpen(matches: (p: PendingOpen) => boolean, now = Date.now()): Promise<PendingOpen | undefined> {
    const file = path.join(this.dir, PENDING_FILE);
    let p: PendingOpen;
    try {
      p = JSON.parse(await fs.readFile(file, 'utf8')) as PendingOpen;
    } catch {
      return undefined;
    }
    const stale = !p || !isHistoryId(p.id) || typeof p.at !== 'number' || now - p.at > PENDING_MAX_AGE_MS;
    if (stale) {
      await fs.rm(file, { force: true });
      return undefined;
    }
    if (!matches(p)) return undefined;
    await fs.rm(file, { force: true });
    return p;
  }
}

async function writeAtomic(file: string, content: string): Promise<void> {
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  await fs.writeFile(tmp, content, 'utf8');
  try {
    await fs.rename(tmp, file);
  } catch {
    // Windows refuses the rename while another program (a virus scanner) has the file open.
    await fs.writeFile(file, content, 'utf8');
    await fs.rm(tmp, { force: true });
  }
}

/** Same folder or workspace file (URI strings compared case-insensitively for Windows file paths). */
export function sameWorkspace(a: HistoryWorkspace | undefined, b: HistoryWorkspace | undefined): boolean {
  if (!a || !b) return false;
  if (a.file || b.file) return !!a.file && !!b.file && sameUri(a.file, b.file);
  return !!a.folders[0] && !!b.folders[0] && sameUri(a.folders[0], b.folders[0]);
}

export function sameUri(a: string, b: string): boolean {
  const norm = (s: string) => {
    let v = s.replace(/\/+$/, '');
    try {
      v = decodeURIComponent(v);
    } catch {
      // keep as is
    }
    return /^file:/i.test(v) ? v.toLowerCase() : v;
  };
  return norm(a) === norm(b);
}
