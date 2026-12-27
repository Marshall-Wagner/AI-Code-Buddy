/**
 * Recognizes commands that publish or change things outside this computer: `git push` and GitHub CLI
 * commands that create, edit or delete pull requests, releases, repositories, issues and so on.
 * Their approval is governed by a separate setting (aiCodeBuddy.autoApprove.gitPush).
 *
 * Two different questions, answered differently on purpose:
 *  - Does the command line push? Answered generously, so "Ask" and "Block" are hard to get around: every
 *    simple command (split at ; & | newlines brackets and backticks, outside quotes), every command run
 *    inside "$(...)" or a shell such as `cmd /c` / `pwsh -Command`, and every word position is looked at,
 *    so `if x; then git push; fi`, `sudo -u me git push` and `timeout 60 git push` are found. Words inside
 *    quoted arguments are data: `git commit -m "fix git push"` is not a push.
 *  - Is the line nothing but a plain push? Answered strictly, because "Auto-approve" runs it unseen: one
 *    simple command, the program word exactly `git` or `gh` (no path, no wrapper, no VAR= prefix), no git
 *    options that run programs, and no command substitution anywhere.
 */
import type { GitPushPolicy } from '../protocol';

export interface RemoteChangeInfo {
  /** A short name for the remote change, e.g. "git push" or "gh pr create". */
  change: string;
  /** The whole command line is just that one plain git/gh invocation (nothing else runs with it). */
  only: boolean;
}

export interface AnalyzeOptions {
  /** cmd.exe runs a git.bat/git.cmd from the current folder before the real git, so nothing counts as plain. */
  shellSearchesCurrentFolder?: boolean;
}

/** Splits a command line into simple commands at separators outside quotes. */
export function splitCommands(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quote: string | undefined;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      cur += ch;
      if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (';&|\n\r(){}`'.includes(ch)) {
      // PowerShell's call operator "& cmd" is kept as a word of the next command.
      if (ch === '&' && line[i + 1] !== '&' && !cur.trim()) {
        cur += ch;
        continue;
      }
      if (cur.trim()) out.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/**
 * Commands that bash and PowerShell run even inside double quotes: "$(...)" and "`...`" (backticks are
 * command substitution in bash). Returned so they are checked as well.
 */
export function substitutionsInDoubleQuotes(line: string): string[] {
  const out: string[] = [];
  let inDouble = false;
  let inSingle = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (inDouble && ch === '$' && line[i + 1] === '(') {
      let depth = 0;
      let j = i + 1;
      for (; j < line.length; j++) {
        if (line[j] === '(') depth++;
        else if (line[j] === ')' && --depth === 0) break;
      }
      out.push(line.slice(i + 2, j));
      i = j;
    } else if (inDouble && ch === '`') {
      // Scan for the closing backtick, skipping escaped characters (\` and \\):
      // a plain indexOf would end the substitution at an escaped backtick and misread the rest.
      let j = i + 1;
      while (j < line.length) {
        if (line[j] === '\\' && j + 1 < line.length) {
          j += 2;
          continue;
        }
        if (line[j] === '`') break;
        j++;
      }
      if (j >= line.length) break;
      out.push(line.slice(i + 1, j));
      i = j;
    }
  }
  return out;
}

/** Words of a simple command, with quotes removed. */
export function splitWords(cmd: string): string[] {
  const words: string[] = [];
  let cur = '';
  let quote: string | undefined;
  let started = false;
  for (const ch of cmd) {
    if (quote) {
      if (ch === quote) quote = undefined;
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      started = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (started || cur) words.push(cur);
      cur = '';
      started = false;
      continue;
    }
    cur += ch;
    started = true;
  }
  if (started || cur) words.push(cur);
  return words;
}

/** "C:\Program Files\Git\cmd\git.exe" → "git". */
function programName(word: string): string {
  return (word.split(/[\\/]/).pop() ?? '').toLowerCase().replace(/\.(exe|cmd|bat|com|ps1)$/, '');
}

const SHELLS = new Set(['cmd', 'powershell', 'pwsh', 'bash', 'sh', 'zsh', 'dash', 'fish', 'wsl', 'git-bash']);
const SHELL_RUN_FLAG = /^([-/](c|k|command|e|exec|encodedcommand)|--command|--exec|--)$/i;

/** Global git options that take a separate value. */
const GIT_VALUE_OPTIONS = new Set(['-c', '-C', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--super-prefix', '--config-env']);

const GH_WRITES: Record<string, Set<string>> = {
  pr: new Set(['create', 'merge', 'close', 'reopen', 'edit', 'comment', 'review', 'ready', 'lock', 'unlock']),
  release: new Set(['create', 'upload', 'delete', 'edit', 'delete-asset']),
  repo: new Set(['create', 'delete', 'edit', 'fork', 'sync', 'rename', 'archive', 'unarchive', 'deploy-key']),
  issue: new Set(['create', 'close', 'reopen', 'edit', 'comment', 'delete', 'transfer', 'lock', 'unlock', 'pin', 'unpin']),
  workflow: new Set(['run', 'enable', 'disable']),
  run: new Set(['rerun', 'cancel', 'delete']),
  gist: new Set(['create', 'edit', 'delete', 'rename']),
  secret: new Set(['set', 'delete']),
  variable: new Set(['set', 'delete']),
  label: new Set(['create', 'edit', 'delete', 'clone']),
  cache: new Set(['delete']),
  ruleset: new Set(['create', 'delete']),
};

/** Fields sent with `gh api` (-f/-F/--field/--raw-field), as "key=value" strings. */
function ghApiFields(args: string[]): string[] {
  const fields: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const m = /^(-f|-F|--field|--raw-field)(?:=(.*))?$/.exec(a) ?? /^(-[fF])(.+)$/.exec(a);
    if (!m) continue;
    if (m[2] !== undefined && m[2] !== '') fields.push(m[2]);
    else if (i + 1 < args.length) fields.push(args[++i]);
  }
  return fields;
}

function ghApiWrites(args: string[]): boolean {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const method = /^(?:-X|--method)(?:=)?(.*)$/i.exec(a);
    if (method) {
      const value = (method[1] || args[i + 1] || '').toUpperCase();
      if (/^(POST|PUT|PATCH|DELETE)$/.test(value)) return true;
      if (/^(GET|HEAD)$/.test(value)) return false;
    }
    if (a === '--input') return true;
  }
  const endpoint = args.find((a) => !a.startsWith('-'));
  const fields = ghApiFields(args);
  if (!fields.length) return false;
  // GraphQL always sends fields; only mutations change anything.
  if (endpoint === 'graphql') return fields.some((f) => /\bmutation\b/i.test(f));
  return true; // fields make gh default to POST
}

/** The git subcommand after global options, starting at `start`. */
function gitSubcommand(words: string[], start: number): { name?: string; index: number } {
  let j = start;
  while (j < words.length && words[j].startsWith('-')) j += GIT_VALUE_OPTIONS.has(words[j]) ? 2 : 1;
  return { name: words[j]?.toLowerCase(), index: j };
}

/** The remote change made by a git/gh invocation whose program word is at `i`, if any. */
function changeAt(words: string[], i: number): string | undefined {
  const prog = programName(words[i]);
  if (prog === 'git') return gitSubcommand(words, i + 1).name === 'push' ? 'git push' : undefined;
  if (prog === 'gh') {
    const [group, action] = [words[i + 1]?.toLowerCase(), words[i + 2]?.toLowerCase()];
    if (group === 'api') return ghApiWrites(words.slice(i + 2)) ? 'gh api (write)' : undefined;
    if (group && action && GH_WRITES[group]?.has(action)) return `gh ${group} ${action}`;
  }
  return undefined;
}

/** Looks at every word of one simple command, and into shells and Invoke-Expression it starts. */
function findInWords(words: string[], depth: number): string | undefined {
  for (let i = 0; i < words.length; i++) {
    const found = changeAt(words, i);
    if (found) return found;
    if (depth >= 3) continue;
    const prog = programName(words[i]);
    const rest = words.slice(i + 1);
    if (prog === 'iex' || prog === 'invoke-expression') {
      const nested = findInLine(rest.filter((a) => !/^-command$/i.test(a)).join(' '), depth + 1);
      if (nested) return nested;
    } else if (SHELLS.has(prog)) {
      const flag = rest.findIndex((a) => SHELL_RUN_FLAG.test(a));
      const inner = flag >= 0 ? rest.slice(flag + 1) : prog === 'wsl' ? rest.filter((a) => !a.startsWith('-')) : [];
      const nested = inner.length ? findInLine(inner.join(' '), depth + 1) : undefined;
      if (nested) return nested;
    }
  }
  return undefined;
}

function findInLine(line: string, depth: number): string | undefined {
  for (const cmd of splitCommands(line)) {
    const found = findInWords(splitWords(cmd), depth);
    if (found) return found;
  }
  if (depth < 3) {
    for (const inner of substitutionsInDoubleQuotes(line)) {
      const found = findInLine(inner, depth + 1);
      if (found) return found;
    }
  }
  return undefined;
}

/** Command substitution and similar, anywhere in the line (quotes do not stop bash or PowerShell). */
const SUBSTITUTION = /\$\(|\$\{|`|@\(|<\(|>\(/;

/** The line is one plain `git push ...` or `gh ...` call that runs nothing else. */
function isPlainInvocation(line: string, opts: AnalyzeOptions): boolean {
  if (opts.shellSearchesCurrentFolder || SUBSTITUTION.test(line)) return false;
  const commands = splitCommands(line);
  if (commands.length !== 1) return false;
  const words = splitWords(commands[0]);
  const first = words[0]?.toLowerCase();
  if (first === 'git' || first === 'git.exe') {
    // Only harmless global options: -c, --exec-path and friends can run any program.
    let j = 1;
    while (j < words.length && words[j].startsWith('-')) {
      if (words[j] === '-C') j += 2;
      else if (words[j] === '--no-pager') j++;
      else return false;
    }
    if (words[j]?.toLowerCase() !== 'push') return false;
    // --receive-pack / --exec name the program run on the "remote", which can be a local path.
    return !words.slice(j + 1).some((a) => /^--(receive-pack|exec)(=|$)/i.test(a));
  }
  return first === 'gh' || first === 'gh.exe';
}

/** The remote change a command line makes (and whether it is a plain call that does nothing else), or undefined. */
export function analyzeRemoteChange(command: string, opts: AnalyzeOptions = {}): RemoteChangeInfo | undefined {
  const change = findInLine(command, 0);
  if (!change) return undefined;
  return { change, only: isPlainInvocation(command, opts) };
}

/** A short name for the remote change the command makes ("git push", "gh pr create"), or undefined. */
export function remoteChange(command: string): string | undefined {
  return analyzeRemoteChange(command)?.change;
}

export function parseGitPushPolicy(value: unknown): GitPushPolicy {
  return value === 'auto' || value === 'block' ? value : 'ask';
}
