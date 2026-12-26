import * as fs from 'fs';
import * as path from 'path';

export interface ShellInfo {
  file: string;
  args: (command: string) => string[];
  /** Pass arguments to cmd.exe without Node's quoting. */
  verbatim: boolean;
  label: string;
  /** Hint for the model about the shell syntax. */
  hint: string;
}

/** Set for every command the agent runs: no prompts for git credentials, no pagers, no colors. */
export const COMMAND_ENV: Record<string, string> = { GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat', PAGER: 'cat', NO_COLOR: '1' };

let cachedWindowsDefault: string | undefined;

function findOnPath(exe: string): string | undefined {
  for (const dir of (process.env.PATH ?? process.env.Path ?? '').split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, exe);
    if (fs.existsSync(candidate)) return candidate;
  }
  return undefined;
}

/** PowerShell 7 if installed, else Windows PowerShell by absolute path (it is not always on PATH), else cmd.exe. */
function windowsDefaultShell(): string {
  if (cachedWindowsDefault) return cachedWindowsDefault;
  const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT ?? 'C:\\Windows';
  const windowsPowerShell = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  cachedWindowsDefault =
    findOnPath('pwsh.exe') ??
    (fs.existsSync(windowsPowerShell) ? windowsPowerShell : undefined) ??
    findOnPath('powershell.exe') ??
    process.env.ComSpec ??
    'cmd.exe';
  return cachedWindowsDefault;
}

export function resolveShell(setting: string, platform: NodeJS.Platform = process.platform): ShellInfo {
  const configured = setting.trim();
  const file = configured || (platform === 'win32' ? windowsDefaultShell() : process.env.SHELL || '/bin/bash');
  const base = path.basename(file).toLowerCase();

  if (/^(powershell|pwsh)(\.exe)?$/.test(base)) {
    const isCore = base.startsWith('pwsh');
    return {
      file,
      args: (c) => ['-NoProfile', '-NonInteractive', '-Command', c],
      verbatim: false,
      label: isCore ? 'PowerShell 7 (pwsh)' : 'Windows PowerShell',
      hint: isCore
        ? 'Use PowerShell syntax.'
        : 'Use PowerShell 5 syntax: chain commands with `;` (not `&&`), e.g. `cd sub; npm test`.',
    };
  }
  if (/^cmd(\.exe)?$/.test(base)) {
    return {
      file,
      args: (c) => ['/d', '/s', '/c', `"${c}"`],
      verbatim: true,
      label: 'cmd.exe',
      hint: 'Use cmd.exe syntax.',
    };
  }
  return {
    file,
    args: (c) => ['-c', c],
    verbatim: false,
    label: base.replace(/\.exe$/, ''),
    hint: 'Use POSIX shell syntax.',
  };
}
