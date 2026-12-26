/* Minimal stand-in for the `vscode` module so the agent can be exercised outside VS Code. */
import * as path from 'node:path';

/** User (global) settings. */
export const settings: Record<string, unknown> = {};
/** This workspace's .vscode/settings.json; wins over `settings` (VS Code ignores it for restricted settings when untrusted, not modelled here). */
export const workspaceSettings: Record<string, unknown> = {};

export class Uri {
  constructor(
    readonly scheme: string,
    readonly fsPath: string,
    readonly path: string,
  ) {}
  static file(p: string): Uri {
    return new Uri('file', p, p.replace(/\\/g, '/'));
  }
  static parse(s: string): Uri {
    return s.startsWith('file://') ? Uri.file(decodeURIComponent(s.slice(7))) : new Uri('unknown', s, s);
  }
  static from(c: { scheme: string; path: string }): Uri {
    return new Uri(c.scheme, c.path, c.path);
  }
  static joinPath(base: Uri, ...parts: string[]): Uri {
    return Uri.file(path.join(base.fsPath, ...parts));
  }
  toString(): string {
    return `${this.scheme}://${this.path}`;
  }
}

export class Range {}
export class WorkspaceEdit {
  replace(): void {}
}
export class RelativePattern {
  constructor(
    readonly base: unknown,
    readonly pattern: string,
  ) {}
}
export class TabInputTextDiff {}
export const ConfigurationTarget = { Global: 1, Workspace: 2 };

export const workspace = {
  isTrusted: true,
  onDidGrantWorkspaceTrust: () => ({ dispose() {} }),
  workspaceFolders: [] as Array<{ uri: Uri }>,
  textDocuments: [] as unknown[],
  getConfiguration: (section: string) => ({
    get: <T>(key: string, def?: T): T | undefined => {
      const k = `${section}.${key}`;
      if (k in workspaceSettings) return workspaceSettings[k] as T;
      return k in settings ? (settings[k] as T) : def;
    },
    inspect: (key: string) => {
      const k = `${section}.${key}`;
      return { key: k, globalValue: settings[k], workspaceValue: workspaceSettings[k] };
    },
    update: async (key: string, value: unknown, target?: number) => {
      const store = target === ConfigurationTarget.Workspace ? workspaceSettings : settings;
      if (value === undefined) delete store[`${section}.${key}`];
      else store[`${section}.${key}`] = value;
    },
  }),
  /** A small real search: walks the base folder and matches simple globs (**, *, ?, {a,b}). */
  findFiles: async (include: RelativePattern | string, _exclude?: unknown, max = 5000): Promise<Uri[]> => {
    if (typeof include === 'string') return [];
    const fsSync = require('node:fs') as typeof import('node:fs');
    const pathMod = require('node:path') as typeof import('node:path');
    const base = (include.base as Uri).fsPath;
    const glob = include.pattern
      .replace(/[.+^$()|[\]\\]/g, '\\$&')
      .replace(/\{([^}]*)\}/g, (_m, alts: string) => `(?:${alts.split(',').join('|')})`)
      .replace(/\*\*\//g, '\u0000')
      .replace(/\*/g, '[^/]*')
      .replace(/\?/g, '.')
      .replace(/\u0000/g, '(?:.*/)?');
    const re = new RegExp(`^${glob}$`);
    const out: Uri[] = [];
    const walk = (dir: string, rel: string) => {
      let entries: import('node:fs').Dirent[] = [];
      try {
        entries = fsSync.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (out.length >= max) return;
        const childRel = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) {
          if (!['node_modules', '.git', 'build', 'out'].includes(e.name)) walk(pathMod.join(dir, e.name), childRel);
        } else if (re.test(childRel)) out.push(Uri.file(pathMod.join(dir, e.name)));
      }
    };
    walk(base, '');
    return out;
  },
  openTextDocument: async (arg: Uri | { content?: string; language?: string }) => {
    opened.push(arg);
    if (arg instanceof Uri) setTimeout(() => documentHooks.onOpen?.(arg.fsPath), 5);
    return { uri: arg instanceof Uri ? arg : Uri.parse('untitled:doc'), ...(arg instanceof Uri ? {} : arg) };
  },
  applyEdit: async () => true,
  registerTextDocumentContentProvider: () => ({ dispose() {} }),
};

/** Documents opened with openTextDocument (a Uri, or { content } for an untitled one). */
export const opened: unknown[] = [];

/** Scripted answers for input boxes and message dialogs (each call takes the next one; empty = dismissed). */
export const answers = {
  input: [] as Array<string | undefined>,
  message: [] as Array<string | undefined>,
  shown: [] as string[],
  /** Files chosen in save and open dialogs (empty = cancelled). */
  save: [] as Array<Uri | undefined>,
  open: [] as Array<Uri[] | undefined>,
};

export const window = {
  activeTextEditor: undefined as unknown,
  showInformationMessage: async (msg: string, ..._args: unknown[]) => {
    answers.shown.push(msg);
    return answers.message.shift();
  },
  showWarningMessage: async (msg: string, ..._args: unknown[]) => {
    answers.shown.push(msg);
    return answers.message.shift();
  },
  showErrorMessage: async (msg: string, ..._args: unknown[]) => {
    answers.shown.push(msg);
    return undefined;
  },
  showInputBox: async (..._args: unknown[]) => answers.input.shift(),
  showOpenDialog: async (..._args: unknown[]) => answers.open.shift(),
  showSaveDialog: async (..._args: unknown[]) => answers.save.shift(),
  showTextDocument: async (..._args: unknown[]) => undefined,
  tabGroups: { all: [] as Array<{ tabs: unknown[] }>, close: async () => true },
};

export const DiagnosticSeverity = { Error: 0, Warning: 1, Information: 2, Hint: 3 };
export const diagnostics = new Map<string, unknown[]>();
const diagnosticListeners = new Set<(e: { uris: Uri[] }) => void>();
export const languages = {
  getDiagnostics: (uri: Uri) => diagnostics.get(uri.fsPath) ?? [],
  onDidChangeDiagnostics: (listener: (e: { uris: Uri[] }) => void) => {
    diagnosticListeners.add(listener);
    return { dispose: () => diagnosticListeners.delete(listener) };
  },
};
/** Simulates a language server publishing diagnostics for a file. */
export function publishDiagnostics(fsPath: string, list: unknown[]): void {
  diagnostics.set(fsPath, list);
  for (const l of [...diagnosticListeners]) l({ uris: [Uri.file(fsPath)] });
}
/** Test hook: called when the agent opens a document (like a language server analyzing it). */
export const documentHooks: { onOpen?: (fsPath: string) => void } = {};

export const commands = {
  executeCommand: async (..._args: unknown[]): Promise<unknown> => undefined,
};

export class MemoryMemento {
  private readonly data = new Map<string, unknown>();
  get<T>(key: string, def?: T): T | undefined {
    return this.data.has(key) ? (this.data.get(key) as T) : def;
  }
  async update(key: string, value: unknown): Promise<void> {
    // Round-trip through JSON like VS Code does, so non-serializable state is caught.
    if (value === undefined) this.data.delete(key);
    else this.data.set(key, JSON.parse(JSON.stringify(value)));
  }
  keys(): string[] {
    return [...this.data.keys()];
  }
}

export class MemorySecrets {
  private readonly data = new Map<string, string>();
  async get(key: string): Promise<string | undefined> {
    return this.data.get(key);
  }
  async store(key: string, value: string): Promise<void> {
    this.data.set(key, value);
  }
  async delete(key: string): Promise<void> {
    this.data.delete(key);
  }
}
