/**
 * Windows PATH guard. Commands that permanently change PATH need approval, and the persistent user/system
 * PATH is compared before and after every command the agent runs. Damage (the classic `setx PATH
 * "%PATH%;..."` corruption: truncation to 1024 characters, a literal %PATH%, the system PATH copied into
 * the user PATH, mass deletions) is detected and can be restored from the snapshot.
 */
import { execFile } from 'child_process';

export type PathScope = 'user' | 'machine';

export interface PathValue {
  type: string;
  value: string;
}

export interface PathSnapshot {
  user?: PathValue;
  machine?: PathValue;
}

export interface PathChange {
  scope: PathScope;
  before?: PathValue;
  after?: PathValue;
  added: string[];
  removed: string[];
  damaged: boolean;
  reasons: string[];
}

export interface PathGuardIO {
  read(): Promise<PathSnapshot>;
  restore(scope: PathScope, value: PathValue): Promise<void>;
}

const KEYS: Record<PathScope, string> = {
  user: 'HKCU\\Environment',
  machine: 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment',
};

/** Parses the output of `reg query <key> /v Path`. */
export function parseRegQuery(output: string): PathValue | undefined {
  const m = /^[ \t]*Path[ \t]+(REG_\w+)[ \t]{2,}(.*)$/im.exec(output) ?? /^[ \t]*Path[ \t]+(REG_\w+)[ \t]*$/im.exec(output);
  return m ? { type: m[1], value: (m[2] ?? '').replace(/\r$/, '') } : undefined;
}

function runReg(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('reg', args, { windowsHide: true, timeout: 10000 }, (err, stdout, stderr) =>
      err ? reject(new Error(String(stderr || err.message).trim())) : resolve(stdout),
    );
  });
}

export const windowsPathIO: PathGuardIO = {
  async read() {
    const snap: PathSnapshot = {};
    for (const scope of ['user', 'machine'] as const) {
      try {
        snap[scope] = parseRegQuery(await runReg(['query', KEYS[scope], '/v', 'Path']));
      } catch {
        snap[scope] = undefined;
      }
    }
    return snap;
  },
  async restore(scope, value) {
    await runReg(['add', KEYS[scope], '/v', 'Path', '/t', value.type === 'REG_SZ' ? 'REG_SZ' : 'REG_EXPAND_SZ', '/d', value.value, '/f']);
    // setx broadcasts WM_SETTINGCHANGE so Explorer and new terminals pick up the restored value.
    await new Promise<void>((resolve) => execFile('setx', ['LOCAL_AGENT_ENV_REFRESH', '1'], { windowsHide: true }, () => resolve()));
    await runReg(['delete', 'HKCU\\Environment', '/v', 'LOCAL_AGENT_ENV_REFRESH', '/f']).catch(() => undefined);
  },
};

export function pathEntries(value: string | undefined): string[] {
  return (value ?? '')
    .split(';')
    .map((e) => e.trim())
    .filter(Boolean);
}

function norm(entry: string): string {
  return entry.replace(/[\\/]+$/, '').toLowerCase();
}

/** Compares two snapshots and decides whether a change looks like damage. */
export function analyzePathChange(before: PathSnapshot, after: PathSnapshot): PathChange[] {
  const changes: PathChange[] = [];
  for (const scope of ['user', 'machine'] as const) {
    const b = before[scope];
    const a = after[scope];
    if ((b?.value ?? '') === (a?.value ?? '') && (b?.type ?? '') === (a?.type ?? '')) continue;
    const bEntries = pathEntries(b?.value);
    const aEntries = pathEntries(a?.value);
    const bSet = new Set(bEntries.map(norm));
    const aSet = new Set(aEntries.map(norm));
    const added = aEntries.filter((e, i) => !bSet.has(norm(e)) && aEntries.findIndex((x) => norm(x) === norm(e)) === i);
    const removed = bEntries.filter((e, i) => !aSet.has(norm(e)) && bEntries.findIndex((x) => norm(x) === norm(e)) === i);
    const reasons: string[] = [];

    if (/%path%/i.test(a?.value ?? '') && !/%path%/i.test(b?.value ?? '')) {
      reasons.push('it now contains a literal %PATH%, which makes PATH refer to itself');
    }
    if ((a?.value.length ?? 0) === 1024 && (b?.value.length ?? 0) > 1024) {
      reasons.push('it was cut off at exactly 1024 characters (setx truncation)');
    }
    if (b && bEntries.length && !aEntries.length) reasons.push('it was emptied');
    else if (removed.length >= 3 || (bEntries.length >= 4 && removed.length > bEntries.length / 4)) {
      reasons.push(`${removed.length} existing entries were removed`);
    }
    const unique = new Set(aEntries.map(norm)).size;
    if (aEntries.length >= 8 && unique / aEntries.length < 0.6 && aEntries.length > bEntries.length * 1.5) {
      reasons.push('it is now full of duplicate entries');
    }
    const other = pathEntries(before[scope === 'user' ? 'machine' : 'user']?.value).map(norm);
    const copied = added.filter((e) => other.includes(norm(e)));
    if (copied.length >= 5) {
      reasons.push(`${copied.length} entries from the ${scope === 'user' ? 'system' : 'user'} PATH were copied into it`);
    }
    changes.push({ scope, before: b, after: a, added, removed, damaged: reasons.length > 0, reasons });
  }
  return changes;
}

/**
 * If a command permanently changes PATH (or other persistent environment variables), returns a warning.
 * Changes that only affect the current process ($env:PATH = ..., set PATH=..., export PATH=...) are fine.
 */
export function pathModifyingCommand(command: string): string | undefined {
  const c = command.replace(/\s+/g, ' ');
  if (/\bsetx(?:\.exe)?\s+(?:\/m\s+)?["']?path["']?(?:\s|$)/i.test(c)) {
    return 'This command permanently changes PATH with setx. setx cuts values off at 1024 characters and saves the expanded %PATH% (system + user entries) into the user PATH, which is how PATH usually gets corrupted.';
  }
  if (/SetEnvironmentVariable\s*\(\s*['"]path['"]/i.test(c) && /\b(user|machine)\b/i.test(c)) {
    return 'This command permanently changes the user or system PATH.';
  }
  if (/\breg(?:\.exe)?\s+(?:add|delete|import)\b[^|;&]*\\environment\b/i.test(c) || /Set-ItemProperty[^|;&]*Environment/i.test(c)) {
    return 'This command edits the environment variables in the Windows registry.';
  }
  if (/\bsetx(?:\.exe)?\s/i.test(c)) {
    return 'setx permanently changes a user environment variable.';
  }
  return undefined;
}

/** Human-readable description of a change for notices and the model. */
export function describePathChange(c: PathChange): string {
  const scope = c.scope === 'user' ? 'user PATH' : 'system PATH';
  const parts: string[] = [];
  if (c.added.length) parts.push(`added: ${c.added.slice(0, 5).join('; ')}${c.added.length > 5 ? ` (+${c.added.length - 5} more)` : ''}`);
  if (c.removed.length) parts.push(`removed: ${c.removed.slice(0, 5).join('; ')}${c.removed.length > 5 ? ` (+${c.removed.length - 5} more)` : ''}`);
  if (!parts.length) parts.push('value changed');
  return `The ${scope} changed (${parts.join(', ')})${c.damaged ? `. It looks damaged: ${c.reasons.join('; ')}` : ''}.`;
}
