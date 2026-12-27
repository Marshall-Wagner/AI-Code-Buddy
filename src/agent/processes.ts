import { ChildProcess, execFile, spawn } from 'child_process';
import * as fs from 'fs';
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

/** taskkill by absolute path: System32 is not always on PATH. */
function taskkillPath(): string {
  return path.join(process.env.SystemRoot ?? process.env.SYSTEMROOT ?? 'C:\\Windows', 'System32', 'taskkill.exe');
}

/** Ends these processes and everything they started (Windows); resolves when taskkill is done. */
export function taskkill(pids: number[]): Promise<boolean> {
  const unique = [...new Set(pids.filter((p) => p > 0))].slice(0, 500);
  if (!unique.length) return Promise.resolve(true);
  return new Promise((resolve) => {
    const tk = spawn(taskkillPath(), ['/T', '/F', ...unique.flatMap((p) => ['/PID', String(p)])], { windowsHide: true, stdio: 'ignore' });
    tk.on('error', () => resolve(false));
    tk.on('close', () => resolve(true));
  });
}

/**
 * Stops a live shell and everything it started (that is still connected to it). Resolves when the stop
 * was carried out (on Windows: when taskkill is done), so a caller that is about to exit can wait for it.
 */
export async function killTree(child: ChildProcess): Promise<void> {
  if (!child.pid) return;
  if (process.platform === 'win32') {
    if (!(await taskkill([child.pid]))) child.kill();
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
  await taskkill(pids);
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
// Everything this window has running: stopped when VS Code closes the extension

interface Tracked {
  child: ChildProcess;
  startedAt: number;
  /** POSIX: it leads its own process group (spawned detached), which is stopped as a whole. */
  group: boolean;
  /** It keeps running after its tool call finished. */
  background: boolean;
}

const tracked = new Map<ChildProcess, Tracked>();

/**
 * Remembers a program from its start until its output closes, so it is stopped when VS Code closes the
 * extension, also in the middle of a tool call. `group`: it was spawned detached (POSIX process group).
 */
export function trackCommand(child: ChildProcess, startedAt: number, group = true): void {
  if (!child.pid || tracked.has(child)) return;
  const pid = child.pid;
  tracked.set(child, { child, startedAt, group, background: false });
  tellWatchdog(`+${pid} ${Math.round(startedAt)} ${group ? 1 : 0}`);
  // Its output closes when every program holding it has ended.
  child.once('close', () => {
    if (tracked.delete(child)) tellWatchdog(`-${pid}`);
  });
}

/** Remembers a command that keeps running after its tool call finished. */
export function keepInBackground(child: ChildProcess, startedAt: number): void {
  trackCommand(child, startedAt);
  const entry = tracked.get(child);
  if (entry) entry.background = true;
}

export function backgroundCount(): number {
  return [...tracked.values()].filter((t) => t.background).length;
}

/**
 * Stops every program this window started that still runs: commands left running, background processes,
 * a command or page check in the middle of its tool call. Called when the extension is deactivated:
 * VS Code waits at most 5 seconds and then ends the extension host, which ends the shells it started
 * but not the programs those started, so this is quick and waits for every stop it starts.
 */
export async function stopAllCommands(): Promise<void> {
  const entries = [...tracked.values()];
  tracked.clear();
  try {
    await stopEntries(entries);
  } finally {
    // Everything was stopped here: the watchdog has nothing left to do.
    endWatchdog();
  }
}

async function stopEntries(entries: Tracked[]): Promise<void> {
  if (!entries.length) return;
  if (process.platform !== 'win32') {
    const signal = (t: Tracked, sig: NodeJS.Signals) => {
      try {
        if (t.group && t.child.pid) process.kill(-t.child.pid, sig);
        else t.child.kill(sig);
      } catch {
        // Already gone.
      }
    };
    entries.forEach((t) => signal(t, 'SIGTERM'));
    await new Promise((r) => setTimeout(r, 300));
    entries.forEach((t) => signal(t, 'SIGKILL'));
    return;
  }
  // The live ones with everything still connected to them, at once.
  const ended = entries.filter((t) => !isRunning(t.child));
  await taskkill(entries.filter((t) => isRunning(t.child)).map((t) => t.child.pid!));
  // A shell that had ended left programs that taskkill cannot find through it: look them up by parent id.
  if (!ended.length) return;
  const all = await listProcesses();
  await taskkill(ended.flatMap((t) => descendantsOf(all, t.child.pid!, t.startedAt).map((p) => p.pid)));
}

// ---------------------------------------------------------------------------------------------
// The watchdog (watchdog.ts): stops what is tracked when the extension host ends without deactivate

let watchdog: ChildProcess | undefined;
let watchdogIdle: NodeJS.Timeout | undefined;
/** The watchdog stays this long after the last tracked program ended (it is started again when needed). */
const WATCHDOG_IDLE_MS = 60_000;

/** Tells the watchdog about a program ("+pid startedAt group") or its end ("-pid"); starts it when needed. */
function tellWatchdog(line: string): void {
  if (watchdogIdle) clearTimeout(watchdogIdle);
  watchdogIdle = undefined;
  if (!watchdog?.stdin?.writable) {
    // Nothing to tell about a program that ended when no watchdog runs.
    if (!line.startsWith('+')) return;
    watchdog = startWatchdog();
    // A new watchdog (the first, or one that ended) hears of everything still running.
    for (const t of tracked.values()) if (t.child.pid) watchdog?.stdin?.write(`+${t.child.pid} ${Math.round(t.startedAt)} ${t.group ? 1 : 0}\n`);
  } else {
    watchdog.stdin.write(`${line}\n`);
  }
  if (!tracked.size && watchdog) {
    watchdogIdle = setTimeout(endWatchdog, WATCHDOG_IDLE_MS);
    watchdogIdle.unref?.();
  }
}

/**
 * Starts the watchdog: the Node.js that runs this extension (VS Code's own executable, run as Node.js),
 * detached, so it outlives the extension host. Its input is a pipe that closes when the extension host
 * ends. It does not keep the extension host (or a test run) from ending.
 */
function startWatchdog(): ChildProcess | undefined {
  const script = path.join(__dirname, 'watchdog.js');
  if (!fs.existsSync(script)) return undefined;
  try {
    const child = spawn(process.execPath, [script], {
      detached: true,
      stdio: ['pipe', 'ignore', 'ignore'],
      windowsHide: true,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    });
    const forget = () => {
      if (watchdog === child) watchdog = undefined;
    };
    child.on('error', forget);
    child.on('exit', forget);
    child.stdin?.on('error', forget);
    child.unref();
    (child.stdin as unknown as { unref?: () => void } | null)?.unref?.();
    return child;
  } catch {
    return undefined;
  }
}

/** Lets the watchdog go: nothing is left for it to stop. */
function endWatchdog(): void {
  if (watchdogIdle) clearTimeout(watchdogIdle);
  watchdogIdle = undefined;
  const w = watchdog;
  watchdog = undefined;
  try {
    w?.stdin?.end('clear\n');
  } catch {
    // It already ended.
  }
}

/** The watchdog's process id, for tests (undefined when none runs). */
export function watchdogPid(): number | undefined {
  return watchdog?.pid;
}
