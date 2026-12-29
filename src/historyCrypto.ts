/**
 * Encryption for the chat history, with a passphrase the user chooses.
 *
 * A random 256-bit data key encrypts the chats (AES-256-GCM, a fresh IV for every write, the chat id and
 * part as associated data so files cannot be swapped). The data key itself is stored only "wrapped":
 * encrypted with a key derived from the passphrase by scrypt. The passphrase is never stored; changing it
 * only re-wraps the data key. Optionally the unwrapped data key is kept in VS Code's SecretStorage (the
 * OS credential store) so the user is not asked again on this computer.
 */
import { createCipheriv, createDecipheriv, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'crypto';

export interface Envelope {
  enc: 1;
  /** Which data key encrypted this (changes when encryption is turned off and on again). */
  keyId: string;
  iv: string;
  tag: string;
  data: string;
}

export interface EncryptionConfig {
  version: 1;
  keyId: string;
  kdf: { name: 'scrypt'; N: number; r: number; p: number; salt: string };
  /** The data key, encrypted with the passphrase key. */
  wrapped: Envelope;
  created: number;
  /**
   * "decrypting" while encryption is being turned off: every window then writes plain text, so no chat
   * ends up encrypted with a key that is about to be deleted.
   */
  state?: 'active' | 'decrypting';
  /** Chats that could not be encrypted when encryption was turned on; they stay readable as plain text. */
  plainIds?: string[];
}

export class WrongPassphraseError extends Error {
  constructor() {
    super('The passphrase is not correct.');
    this.name = 'WrongPassphraseError';
  }
}

/** The history is encrypted and this window has not been unlocked (or holds a key from an older setup). */
export class HistoryLockedError extends Error {
  constructor() {
    super('The chat history is encrypted and locked. Unlock it with your passphrase.');
    this.name = 'HistoryLockedError';
  }
}

export const MIN_PASSPHRASE_LENGTH = 8;
/**
 * scrypt cost: 2^17 × 8 × 128 bytes = 128 MB, about half a second; OWASP's minimum for scrypt (Password
 * Storage Cheat Sheet). Before 1.4.4 it was 2^16; such a key is wrapped again with this cost the next time
 * the passphrase is entered (needsStrongerKdf), and files made with it still open.
 */
const KDF = { N: 2 ** 17, r: 8, p: 1 };

/** The passphrase key of this configuration is cheaper to guess than new ones are. */
export function needsStrongerKdf(config: EncryptionConfig): boolean {
  const k = config.kdf;
  return k.N * k.r * k.p < KDF.N * KDF.r * KDF.p;
}
/** Part of every encrypted history: never rename it (from before 1.0), or existing histories can't be unlocked. */
const WRAP_AAD = 'local-agent-history-key';

function scrypt(passphrase: string, salt: Buffer, params: { N: number; r: number; p: number }): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scryptCb(passphrase.normalize('NFC'), salt, 32, { ...params, maxmem: 256 * params.N * params.r + 1024 * 1024 }, (err, key) =>
      err ? reject(err) : resolve(key),
    ),
  );
}

export function isEnvelope(v: unknown): v is Envelope {
  const e = v as Envelope;
  return !!e && typeof e === 'object' && e.enc === 1 && typeof e.iv === 'string' && typeof e.tag === 'string' && typeof e.data === 'string';
}

function seal(key: Buffer, keyId: string, plain: Buffer, aad: string): Envelope {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(aad, 'utf8'));
  const data = Buffer.concat([c.update(plain), c.final()]);
  return { enc: 1, keyId, iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
}

function open(key: Buffer, env: Envelope, aad: string): Buffer {
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(env.iv, 'base64'));
  d.setAAD(Buffer.from(aad, 'utf8'));
  d.setAuthTag(Buffer.from(env.tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(env.data, 'base64')), d.final()]);
}

/** Encrypts and decrypts history files with the (unwrapped) data key. */
export class HistoryCipher {
  constructor(
    readonly keyId: string,
    private readonly key: Buffer,
  ) {
    if (key.length !== 32) throw new Error('Invalid key.');
  }

  encrypt(plain: string, aad: string): Envelope {
    return seal(this.key, this.keyId, Buffer.from(plain, 'utf8'), aad);
  }

  /** Throws HistoryLockedError for data from another key, and an error for tampered data. */
  decrypt(env: Envelope, aad: string): string {
    if (env.keyId !== this.keyId) throw new HistoryLockedError();
    try {
      return open(this.key, env, aad).toString('utf8');
    } catch {
      throw new Error('An encrypted chat file is damaged or was changed.');
    }
  }

  /** The data key as stored in SecretStorage when the user chose "remember". */
  exportKey(): string {
    return `${this.keyId}:${this.key.toString('base64')}`;
  }
}

/** Turns encryption on: a new data key, wrapped with the passphrase. */
export async function createEncryption(passphrase: string): Promise<{ config: EncryptionConfig; cipher: HistoryCipher }> {
  checkPassphrase(passphrase);
  const dataKey = randomBytes(32);
  const keyId = randomBytes(8).toString('hex');
  const salt = randomBytes(16);
  const kek = await scrypt(passphrase, salt, KDF);
  const config: EncryptionConfig = {
    version: 1,
    keyId,
    kdf: { name: 'scrypt', ...KDF, salt: salt.toString('base64') },
    wrapped: seal(kek, keyId, dataKey, WRAP_AAD),
    created: Date.now(),
  };
  return { config, cipher: new HistoryCipher(keyId, dataKey) };
}

/** Unwraps the data key with the passphrase; WrongPassphraseError when it does not match. */
export async function unlockEncryption(config: EncryptionConfig, passphrase: string): Promise<HistoryCipher> {
  const kek = await scrypt(passphrase, Buffer.from(config.kdf.salt, 'base64'), config.kdf);
  let dataKey: Buffer;
  try {
    dataKey = open(kek, config.wrapped, WRAP_AAD);
  } catch {
    throw new WrongPassphraseError();
  }
  return new HistoryCipher(config.keyId, dataKey);
}

/** The same data key under a new passphrase (the chats need no re-encryption). */
export async function changePassphrase(config: EncryptionConfig, cipher: HistoryCipher, newPassphrase: string): Promise<EncryptionConfig> {
  checkPassphrase(newPassphrase);
  if (cipher.keyId !== config.keyId) throw new HistoryLockedError();
  const salt = randomBytes(16);
  const kek = await scrypt(newPassphrase, salt, KDF);
  const dataKey = Buffer.from(cipher.exportKey().split(':')[1], 'base64');
  return { ...config, kdf: { name: 'scrypt', ...KDF, salt: salt.toString('base64') }, wrapped: seal(kek, config.keyId, dataKey, WRAP_AAD) };
}

/** A remembered key (from SecretStorage), if it belongs to this configuration. */
export function cipherFromStoredKey(config: EncryptionConfig, stored: string | undefined): HistoryCipher | undefined {
  if (!stored) return undefined;
  const [keyId, b64] = stored.split(':');
  if (!b64 || keyId.length !== config.keyId.length || !timingSafeEqual(Buffer.from(keyId), Buffer.from(config.keyId))) return undefined;
  const key = Buffer.from(b64, 'base64');
  return key.length === 32 ? new HistoryCipher(keyId, key) : undefined;
}

export function checkPassphrase(passphrase: string): void {
  if ([...passphrase].length < MIN_PASSPHRASE_LENGTH) {
    throw new Error(`Use at least ${MIN_PASSPHRASE_LENGTH} characters (a few words is easier to remember and stronger).`);
  }
}
