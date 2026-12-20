import { ChildProcess, execFile, spawn } from 'child_process';
import * as path from 'path';

/**
 * Finding and stopping the programs a command started.
 *
 * On Windows `taskkill /T` follows parent ids from a live process, so it misses a program whose shell has
 * already ended (`java ... | Select-Object -First 5` in PowerShell leaves Java running). Such a program
 * still holds the command's output open, and waiting for that output to close would wait forever.
 */

export interface ProcessInfo {
  pid: number;
  ppid: number;
  /** Process group (POSIX only). */
  pgid?: number;
  /** Start time in ms since 1970 (Windows only; 0 when unknown). */
  created: number;
  name: string;
}

/** Every process on the computer with its parent; empty when the list cannot be read. */
export function listProcesses(platform: NodeJS.Platform = process.platform): Promise<ProcessInfo[]> {
  return new Promise((resolve) => {
    const opts = { windowsHide: true, timeout: 20_000, maxBuffer: 32 * 1024 * 1024 };
    if (platform === 'win32') {
      // Windows PowerShell is always installed at this path (wmic is not, on recent Windows).
      const ps = path.join(process.env.SystemRoot ?? process.env.SYSTEMROOT ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const script =
        'Get-CimInstance Win32_Process | ForEach-Object { $c = $_.CreationDate; ' +
        '$t = if ($c) { ([DateTimeOffset]$c).ToUnixTimeMilliseconds() } else { 0 }; ' +
        "'{0} {1} {2} {3}' -f $_.ProcessId, $_.ParentProcessId, $t, $_.Name }";
      execFile(ps, ['-NoProfile', '-NonInteractive', '-Command', script], opts, (_err, stdout) => resolve(parseWindows(String(stdout ?? ''))));
    } else {
      execFile('ps', ['-A', '-o', 'pid=,ppid=,pgid=,comm='], opts, (_err, stdout) => resolve(parsePosix(String(stdout ?? ''))));
    }
  });
}

function parseWindows(text: string): ProcessInfo[] {
  const out: ProcessInfo[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*?)\s*$/.exec(line);
    if (m) out.push({ pid: Number(m[1]), ppid: Number(m[2]), created: Number(m[3]), name: m[4] });
  }
  return out;
}

function parsePosix(text: string): ProcessInfo[] {
  const out: ProcessInfo[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*?)\s*$/.exec(line);
    if (m) out.push({ pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]), created: 0, name: path.basename(m[4]) });
  }
  return out;
}

/**
 * The processes started (directly or not) by the shell `rootPid`, which began at `startedAt` and may have
 * ended. POSIX: the shell leads its own process group (it is spawned detached), so the group is the answer.
 * Windows: parent ids, ignoring processes older than the shell (their parent id is a reused number).
 */
export function descendantsOf(all: ProcessInfo[], rootPid: number, startedAt: number, platform: NodeJS.Platform = process.platform): ProcessInfo[] {
  if (platform !== 'win32') return all.filter((p) => p.pgid === rootPid && p.pid !== rootPid);
  const since = startedAt - 2_000;
  // The shell's id may already belong to a newer process: what that one started is not ours.
  const newOwner = all.find((p) => p.pid === rootPid && p.created && Math.abs(p.created - startedAt) > 5_000);
  const found = new Map<number, ProcessInfo>();
  const parents = new Set([rootPid]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of all) {
      if (found.has(p.pid) || p.pid === rootPid || !parents.has(p.ppid)) continue;
      if (p.created && p.created < since) continue;
      if (newOwner && p.ppid === rootPid && p.created >= newOwner.created) continue;
      found.set(p.pid, p);
      parents.add(p.pid);
      grew = true;
    }
  }
  return [...found.values()];
}

export function isRunning(child: ChildProcess): boolean {
  return child.exitCode === null && child.signalCode === null;
}

/** Stops a live shell and everything it started (that is still connected to it). */
export function killTree(child: ChildProcess): void {
  if (!child.pid) return;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }).on('error', () => child.kill());
  } else {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      child.kill('SIGTERM');
    }
  }
}

/** Stops what a shell started, also when the shell itself has ended. */
export async function killLeftovers(rootPid: number, startedAt: number): Promise<void> {
  if (process.platform !== 'win32') {
    try {
      process.kill(-rootPid, 'SIGKILL');
    } catch {
      // The group is gone.
    }
    return;
  }
  const pids = descendantsOf(await listProcesses(), rootPid, startedAt).map((p) => p.pid);
  if (!pids.length) return;
  await new Promise<void>((resolve) => {
    const tk = spawn('taskkill', ['/T', '/F', ...pids.flatMap((p) => ['/PID', String(p)])], { windowsHide: true, stdio: 'ignore' });
    tk.on('error', () => resolve());
    tk.on('close', () => resolve());
  });
}

/** How to stop the given processes by hand (for the model). */
export function stopHint(rootPid: number, programs: ProcessInfo[], platform: NodeJS.Platform = process.platform): string {
  if (platform !== 'win32') return `kill -- -${rootPid}`;
  const pids = programs.slice(0, 8).map((p) => `/PID ${p.pid}`);
  return `taskkill /T /F ${pids.length ? pids.join(' ') : `/PID ${rootPid}`}`;
}

/** "java.exe (process 1234)" and how many that is, without console hosts that only come along with a program. */
export function describePrograms(programs: ProcessInfo[]): { text: string; count: number } {
  const shown = programs.filter((p) => !/^conhost(\.exe)?$/i.test(p.name));
  const list = (shown.length ? shown : programs).map((p) => `${p.name} (process ${p.pid})`);
  const text = list.length > 4 ? `${list.slice(0, 4).join(', ')} and ${list.length - 4} more` : list.join(', ');
  return { text, count: list.length };
}

// ---------------------------------------------------------------------------------------------
// Commands left running in the background

interface Background {
  child: ChildProcess;
  startedAt: number;
}

const background = new Set<Background>();

/** Remembers a command that keeps running after its tool call finished, to stop it when VS Code closes. */
export function keepInBackground(child: ChildProcess, startedAt: number): void {
  const entry = { child, startedAt };
  background.add(entry);
  // Its output closes when every program holding it has ended.
  child.once('close', () => background.delete(entry));
}

export function backgroundCount(): number {
  return background.size;
}

/** Stops every command that was left running (called when the extension is deactivated). */
export async function stopBackgroundCommands(): Promise<void> {
  const entries = [...background];
  background.clear();
  await Promise.all(
    entries.map(async ({ child, startedAt }) => {
      if (isRunning(child)) killTree(child);
      if (child.pid) await killLeftovers(child.pid, startedAt);
    }),
  );
}
