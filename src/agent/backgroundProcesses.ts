import { ChildProcess, execFile, spawn } from 'child_process';
import * as net from 'net';
import * as path from 'path';
import { StringDecoder } from 'string_decoder';
import { descendantsOf, isRunning, keepInBackground, killLeftovers, killTree, listProcesses } from './processes';
import { COMMAND_ENV, resolveShell } from './shell';

/**
 * Programs the agent keeps running on purpose (dev servers, watchers, apps), by name: started with
 * start_process (which waits until they are ready), read with read_process, stopped with stop_process.
 * They belong to this window: they stop when it closes, and the chat lists them with a Stop button.
 */

/** At most this many run at once. */
export const MAX_RUNNING = 5;
/** Output kept per process (the most recent part). */
const MAX_KEPT = 1_000_000;
/** Ended processes are kept (for their last output) until there are more entries than this. */
const MAX_ENTRIES = 12;
/** After stopping: how long to wait for the output to close before giving up on it. */
const STOP_GIVE_UP_MS = 6_000;
/** How often a port is tried while waiting for it. */
const PORT_POLL_MS = 500;
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g;

/** A running process as the chat lists it. */
export interface ProcessSummary {
  name: string;
  command: string;
  pid?: number;
  startedAt: number;
  urls: string[];
}

interface Entry {
  name: string;
  command: string;
  child: ChildProcess;
  startedAt: number;
  endedAt?: number;
  /** Exit code or signal of the command's shell. */
  exit?: string;
  spawnError?: string;
  /** Its output has closed: nothing it started is running any more (or it was given up on). */
  closed: boolean;
  /** The most recent output (up to MAX_KEPT characters). */
  kept: string;
  /** Characters of output in all. */
  total: number;
  /** `total` when the model last saw the output. */
  readUpTo: number;
  /** Ports it is known to listen on. */
  ports: Set<number>;
  /** Addresses on this computer that appeared in its output. */
  urls: string[];
  /** Who stopped it ('agent': stop_process or the end of a start; 'user': the chat's Stop button). */
  stoppedBy?: 'agent' | 'user';
  /** The model knows that it ended. */
  endReported: boolean;
  waiters: Set<() => void>;
  /** The name is reserved while a start is between checkCanStart and the real entry (two starts of the same name race). */
  reserved?: boolean;
}

export interface StartOptions {
  name: string;
  command: string;
  cwd: string;
  /** How the working folder is shown, e.g. " (in web)". */
  cwdLabel?: string;
  /** The commandShell setting. */
  shell: string;
  /** Ready once this appears in the output. */
  waitFor?: RegExp;
  /** Ready once this port accepts connections. */
  port?: number;
  timeoutMs: number;
  maxChars: number;
  /** The task was stopped: the process is stopped too. */
  signal: AbortSignal;
  /** The chat's "Stop command": the process is stopped. */
  stopSignal?: AbortSignal;
  /** The chat's "Continue while running": stop waiting, it keeps running. */
  keepSignal?: AbortSignal;
  onOutput?(chunk: string): void;
}

export interface StartResult {
  output: string;
  /** Everything, for the chat (when `output` had to be shortened). */
  full?: string;
}

type WaitEnd = 'ready' | 'ended' | 'timeout' | 'kept' | 'stopped' | 'cancelled';

export class ProcessManager {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly onChange: () => void = () => undefined) {}

  /** Throws when a process of this name cannot be started now (checked before asking the user). */
  checkCanStart(name: string): void {
    const existing = this.entries.get(keyOf(name));
    if (existing && !existing.closed) {
      if (existing.reserved) throw new Error(`A process named "${existing.name}" is starting up. Wait for it, or use another name.`);
      throw new Error(`A process named "${existing.name}" is already running (${existing.command}). Stop it with stop_process first, or use another name.`);
    }
    const running = this.runningEntries();
    if (running.length >= MAX_RUNNING) {
      throw new Error(`${running.length} processes are already running (${running.map((e) => e.name).join(', ')}). Stop one with stop_process first.`);
    }
  }

  /**
   * Reserves the name synchronously and returns whether this call holds the reservation: two concurrent
   * starts of the same name can both pass checkCanStart (it only sees entries; the await below would let
   * both spawn), so the reservation is what makes the second start fail instead of overwriting the first
   * entry — which would leave the first child process running but invisible to stop/stopAll.
   */
  private reserveName(name: string): boolean {
    const key = keyOf(name);
    if (this.entries.has(key)) return false;
    const placeholder = {
      name, command: '(starting…)', child: null as unknown as ChildProcess, startedAt: Date.now(),
      closed: false, kept: '', total: 0, readUpTo: 0, ports: new Set<number>(), urls: [], endReported: false, waiters: new Set<() => void>(), reserved: true,
    };
    this.entries.set(key, placeholder);
    return true;
  }

  async start(o: StartOptions): Promise<StartResult> {
    this.checkCanStart(o.name);
    // Reserved before the first await; released again if anything throws before the real entry takes over.
    const key = keyOf(o.name);
    const held = this.reserveName(o.name);
    try {
      if (!held) {
        this.checkCanStart(o.name); // it was reserved (or taken over) between the check and now
        return await this.startUnreserved(o, key);
      }
      return await this.startUnreserved(o, key);
    } catch (e) {
      if (this.entries.get(key)?.reserved) this.entries.delete(key); // free the name again
      throw e;
    }
  }

  private async startUnreserved(o: StartOptions, key: string): Promise<StartResult> {
    const busyBefore = o.port ? await portOpen(o.port) : false;
    const busyBy = busyBefore && o.port ? await portUsers(o.port) : '';
    const shell = resolveShell(o.shell);
    const startedAt = Date.now();
    let child: ChildProcess;
    try {
      child = spawn(shell.file, shell.args(o.command), {
        cwd: o.cwd,
        env: { ...process.env, ...COMMAND_ENV },
        windowsVerbatimArguments: shell.verbatim,
        windowsHide: true,
        // POSIX: its own process group, so everything it starts can be stopped together.
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (e) {
      throw new Error(`Failed to start the command with ${shell.label}: ${(e as Error).message}`);
    }
    const entry: Entry = {
      name: o.name,
      command: o.command,
      child,
      startedAt,
      closed: false,
      kept: '',
      total: 0,
      readUpTo: 0,
      ports: new Set(),
      urls: [],
      endReported: false,
      waiters: new Set(),
    };
    // stopAll (the window closed) may have ended this start while it was waiting for its port:
    // stop the child instead of resurrecting the entry.
    if (this.entries.get(key)?.closed) {
      killTree(child);
      throw new Error(`The "${o.name}" process was stopped before it finished starting.`);
    }
    this.entries.set(key, entry);
    this.prune();

    let live = o.onOutput;
    for (const stream of [child.stdout, child.stderr]) {
      const decoder = new StringDecoder('utf8');
      stream?.on('data', (b: Buffer) => {
        const s = decoder.write(b).replace(ANSI, '');
        if (!s) return;
        this.append(entry, s);
        live?.(s);
      });
    }
    child.on('error', (err) => {
      entry.spawnError = err.message;
      this.markClosed(entry);
    });
    child.on('exit', (code, signal) => {
      entry.exit = code !== null ? String(code) : (signal ?? 'unknown');
      this.notify(entry);
    });
    child.on('close', (code, signal) => {
      entry.exit ??= code !== null ? String(code) : (signal ?? 'unknown');
      this.markClosed(entry);
    });
    if (child.pid) keepInBackground(child, startedAt);
    this.onChange();

    // Waits until it is ready: the text appears, the port opens, or (with neither) it shows a local address.
    let match = '';
    let scanned = 0;
    const end = await this.wait(entry, {
      timeoutMs: o.timeoutMs,
      signal: o.signal,
      stopSignal: o.stopSignal,
      keepSignal: o.keepSignal,
      onOutput: () => {
        if (o.waitFor) {
          const m = o.waitFor.exec(textFrom(entry, Math.max(0, scanned - 300)));
          scanned = entry.total;
          if (m) {
            match = m[0];
            return true;
          }
          return false;
        }
        return !o.port && entry.urls.length > 0;
      },
      onPoll: o.port && !busyBefore ? () => portOpen(o.port!) : undefined,
    });
    live = undefined;
    const afterMs = Date.now() - startedAt;
    if (end === 'ready' && o.port && !o.waitFor && !busyBefore) entry.ports.add(o.port);
    if (end === 'stopped' || end === 'cancelled') await this.stopEntry(entry, 'agent');
    if (entry.closed) entry.endReported = true;

    const lines = [`Started "${entry.name}": ${o.command}${o.cwdLabel ?? ''}${child.pid ? ` (process ${child.pid})` : ''}.`];
    const waited = o.waitFor ? `"${clipOneLine(o.waitFor.source.replace(/\\(.)/g, '$1'), 60)}" has not appeared in its output` : `port ${o.port} does not accept connections`;
    switch (end) {
      case 'ready':
        lines.push(
          match
            ? `Ready after ${duration(afterMs)}: "${clipOneLine(match, 80)}" appeared in its output.`
            : o.port
              ? `Ready after ${duration(afterMs)}: port ${o.port} accepts connections.`
              : `Running: it showed an address on this computer after ${duration(afterMs)}.`,
        );
        break;
      case 'timeout':
        lines.push(
          o.waitFor || (o.port && !busyBefore)
            ? `Not ready after ${duration(afterMs)}: ${waited} yet. It keeps running; check it with read_process (wait_for waits for text) or stop it with stop_process.`
            : o.port
              ? `It is running (waited ${duration(afterMs)}).`
              : `It is running (waited ${duration(afterMs)}; give wait_for or port to wait until it is ready).`,
        );
        break;
      case 'ended':
        lines.push(
          entry.spawnError
            ? `It could not be started: ${entry.spawnError}`
            : `It ended after ${duration(afterMs)} with exit code ${entry.exit ?? 'unknown'}, so it is not running.`,
        );
        break;
      case 'kept':
        lines.push('The user chose to go on without waiting until it is ready; it keeps running.');
        break;
      case 'stopped':
        lines.push('The user stopped it while it was starting.');
        break;
      case 'cancelled':
        lines.push('The task was stopped, so the process was stopped too.');
        break;
    }
    if (entry.urls.length) lines.push(`Addresses in its output: ${entry.urls.join(', ')}`);
    if (busyBefore) {
      lines.push(
        `Note: port ${o.port} was already in use before the start${busyBy ? ` (by ${busyBy})` : ''}, so the port could not tell whether this process is ready. ` +
          'If it fails with "address already in use", stop the other program or use another port.',
      );
    }
    const output = textFrom(entry, 0).trim();
    const status = lines.join('\n');
    const tail = entry.closed ? '' : '\n\nUse read_process to see its new output and stop_process to stop it. fetch_url opens its pages on this computer without asking.';
    entry.readUpTo = entry.total;
    const shown = clipMiddle(output, o.maxChars, 0.5);
    return {
      output: `${status}\n\nOutput so far:\n${shown || '(no output yet)'}${tail}`,
      full: shown.length < output.length ? `${status}\n\nOutput so far:\n${output}${tail}` : undefined,
    };
  }

  /** Lists the processes, or shows one's new output (waiting for some text first, if asked). */
  async read(o: { name?: string; waitFor?: RegExp; timeoutMs: number; tail?: number; maxChars: number; signal: AbortSignal }): Promise<string> {
    if (!o.name) return this.listText();
    const entry = this.find(o.name);
    const lines: string[] = [];
    if (o.waitFor && !entry.closed) {
      const from = entry.readUpTo;
      let scanned = from;
      let match = '';
      const startedWaiting = Date.now();
      const end = await this.wait(entry, {
        timeoutMs: o.timeoutMs,
        signal: o.signal,
        onOutput: () => {
          const m = o.waitFor!.exec(textFrom(entry, Math.max(from, scanned - 300)));
          scanned = entry.total;
          if (m) match = m[0];
          return !!m;
        },
      });
      const text = clipOneLine(o.waitFor.source.replace(/\\(.)/g, '$1'), 60);
      if (end === 'ready') lines.push(`"${clipOneLine(match, 80)}" appeared after ${duration(Date.now() - startedWaiting)}.`);
      else if (end === 'timeout') lines.push(`"${text}" did not appear within ${duration(o.timeoutMs)}.`);
      else if (end === 'cancelled') lines.push('Stopped waiting: the task was stopped.');
    }
    lines.unshift(this.statusLine(entry));
    let body: string;
    if (o.tail && o.tail > 0) {
      const all = entry.kept.replace(/\s+$/, '');
      const last = all.split('\n').slice(-o.tail).join('\n');
      body = `Its last ${o.tail} line${o.tail === 1 ? '' : 's'}:\n${clipMiddle(last, o.maxChars, 0.2) || '(no output)'}`;
    } else {
      const skipped = Math.max(0, entry.total - entry.kept.length - entry.readUpTo);
      const fresh = textFrom(entry, entry.readUpTo).replace(/\s+$/, '');
      body = fresh
        ? `New output${skipped ? ` (${skipped} older characters were not kept)` : ''}:\n${clipMiddle(fresh, o.maxChars, 0.2)}`
        : 'No new output since the last look.';
    }
    entry.readUpTo = entry.total;
    if (entry.closed) entry.endReported = true;
    return `${lines.join('\n')}\n\n${body}`;
  }

  /** Stops a process and everything it started. `by`: who asked (the model, or the user in the chat). */
  async stop(name: string, by: 'agent' | 'user', maxChars = 4000): Promise<string> {
    const entry = this.find(name);
    const unread = () => {
      const text = textFrom(entry, entry.readUpTo).replace(/\s+$/, '');
      entry.readUpTo = entry.total;
      return text ? `\n\nIts last output:\n${clipMiddle(text, maxChars, 0)}` : '';
    };
    if (entry.closed) {
      if (by === 'agent') entry.endReported = true;
      return `"${entry.name}" had already ended (exit code ${entry.exit ?? 'unknown'}).${unread()}`;
    }
    const complete = await this.stopEntry(entry, by);
    return `Stopped "${entry.name}" (${entry.command}).${complete ? '' : ' Some programs it started could not be stopped and may still be running.'}${unread()}`;
  }

  /** Stops everything (the window closes). */
  async stopAll(): Promise<void> {
    await Promise.all(this.runningEntries().map((e) => this.stopEntry(e, 'agent')));
  }

  /** The running processes, for the chat. */
  running(): ProcessSummary[] {
    return this.runningEntries().map((e) => ({ name: e.name, command: e.command, pid: e.child?.pid, startedAt: e.startedAt, urls: [...e.urls] }));
  }

  /** The output kept of a process (for the chat's "Output" button). */
  outputOf(name: string): { name: string; command: string; text: string } | undefined {
    const entry = this.entries.get(keyOf(name));
    return entry ? { name: entry.name, command: entry.command, text: entry.kept } : undefined;
  }

  /**
   * Notes for the model about processes that ended without it knowing: by themselves (a crash) or
   * stopped by the user in the chat. Each is given once.
   */
  takeEndNotes(): string[] {
    const notes: string[] = [];
    for (const e of this.entries.values()) {
      if (!e.closed || e.endReported) continue;
      e.endReported = true;
      notes.push(
        e.stoppedBy === 'user'
          ? `Note: the user stopped the background process "${e.name}" (${e.command}).`
          : `Note: the background process "${e.name}" (${e.command}) ended by itself with exit code ${e.exit ?? 'unknown'}. read_process shows its last output.`,
      );
    }
    return notes;
  }

  /** One line per running process, for the first message of a new task (empty when none run). */
  runningNote(): string {
    const running = this.runningEntries();
    if (!running.length) return '';
    const list = running.map((e) => `"${e.name}" (${e.command}${e.urls.length ? `, ${e.urls[0]}` : ''})`).join(', ');
    return `[Background processes started earlier are still running: ${list}. read_process shows their output; stop_process stops them.]`;
  }

  /** The name of the running process that serves this address on this computer, if one of them does. */
  async ownerOfUrl(url: string): Promise<string | undefined> {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return undefined;
    }
    const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (!(host === 'localhost' || host === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host))) return undefined;
    const port = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
    return this.ownerOfPort(port);
  }

  /** The name of the running process listening on this port (it or a program it started), if any. */
  async ownerOfPort(port: number): Promise<string | undefined> {
    const running = this.runningEntries();
    const known = running.find((e) => e.ports.has(port));
    if (known) return known.name;
    if (!running.length) return undefined;
    const owners = (await listeningPorts()).filter((l) => l.port === port).map((l) => l.pid);
    if (!owners.length) return undefined;
    const all = await listProcesses();
    for (const e of running) {
      const pid = e.child?.pid;
      if (!pid) continue;
      const tree = new Set([pid, ...descendantsOf(all, pid, e.startedAt).map((p) => p.pid)]);
      if (owners.some((o) => tree.has(o))) {
        e.ports.add(port);
        return e.name;
      }
    }
    return undefined;
  }

  // -------------------------------------------------------------------------------------------

  private runningEntries(): Entry[] {
    return [...this.entries.values()].filter((e) => !e.closed);
  }

  private find(name: string): Entry {
    const entry = this.entries.get(keyOf(name));
    if (entry) return entry;
    const names = [...this.entries.values()].map((e) => `"${e.name}"`);
    throw new Error(`No background process is named "${name}". ${names.length ? `There are: ${names.join(', ')}.` : 'None have been started (start one with start_process).'}`);
  }

  private statusLine(e: Entry): string {
    if (e.closed) {
      const by = e.stoppedBy === 'user' ? ' (stopped by the user)' : e.stoppedBy === 'agent' ? ' (stopped)' : '';
      return `"${e.name}" has ended${by}: exit code ${e.exit ?? 'unknown'}, after running ${duration((e.endedAt ?? Date.now()) - e.startedAt)}.`;
    }
    const shellEnded = e.exit !== undefined ? ' Its command ended, but programs it started are still running.' : '';
    return `"${e.name}" is running (${e.command}${e.child?.pid ? `, process ${e.child.pid}` : ''}).${shellEnded}`;
  }

  private listText(): string {
    const all = [...this.entries.values()];
    if (!all.length) return 'No background processes have been started (start one with start_process).';
    const now = Date.now();
    return all
      .map((e) => {
        const state = e.closed ? `ended (exit code ${e.exit ?? 'unknown'}, ${duration(now - (e.endedAt ?? now))} ago)` : `running for ${duration(now - e.startedAt)}`;
        return `- "${e.name}": ${state}: ${e.command}${e.urls.length ? ` (${e.urls.join(', ')})` : ''}`;
      })
      .join('\n');
  }

  private append(e: Entry, s: string): void {
    const before = e.kept.slice(-200);
    e.kept += s;
    e.total += s.length;
    if (e.kept.length > MAX_KEPT * 1.25) e.kept = e.kept.slice(e.kept.length - MAX_KEPT);
    if (e.urls.length < 5) {
      const count = e.urls.length;
      for (const u of localUrls(before + s)) if (!e.urls.includes(u) && e.urls.length < 5) e.urls.push(u);
      // The chat shows its address.
      if (e.urls.length > count) this.onChange();
    }
    this.notify(e);
  }

  private notify(e: Entry): void {
    for (const w of [...e.waiters]) w();
  }

  private markClosed(e: Entry): void {
    if (e.closed) return;
    e.closed = true;
    e.endedAt = Date.now();
    this.notify(e);
    this.onChange();
  }

  /** Ends the process tree; false when its output did not close in time (something may still run). */
  private async stopEntry(e: Entry, by: 'agent' | 'user'): Promise<boolean> {
    if (e.closed) return true;
    if (e.reserved && !e.child) { // still between checkCanStart and the spawn: just free the name
      this.entries.delete(keyOf(e.name));
      this.markClosed(e);
      return true;
    }
    e.stoppedBy ??= by;
    e.endReported = by === 'agent';
    const { child } = e;
    if (isRunning(child)) void killTree(child);
    // A program whose shell has ended is not found through the shell: look it up (Windows) or stop its group.
    const leftovers = setTimeout(() => {
      if (!e.closed && child.pid) void killLeftovers(child.pid, e.startedAt);
    }, isRunning(child) ? 1_500 : 0);
    const closed = await new Promise<boolean>((resolve) => {
      if (e.closed) return resolve(true);
      const timer = setTimeout(() => {
        e.waiters.delete(check);
        resolve(false);
      }, STOP_GIVE_UP_MS);
      const check = () => {
        if (!e.closed) return;
        clearTimeout(timer);
        e.waiters.delete(check);
        resolve(true);
      };
      e.waiters.add(check);
    });
    clearTimeout(leftovers);
    if (!closed) {
      child.stdout?.destroy();
      child.stderr?.destroy();
      this.markClosed(e);
    }
    return closed;
  }

  /** Waits until `onOutput` (after output) or `onPoll` (every half second) says ready, or something ends the wait. */
  private wait(
    e: Entry,
    o: {
      timeoutMs: number;
      signal: AbortSignal;
      stopSignal?: AbortSignal;
      keepSignal?: AbortSignal;
      onOutput?: () => boolean;
      onPoll?: () => Promise<boolean>;
    },
  ): Promise<WaitEnd> {
    return new Promise((resolve) => {
      let done = false;
      const timers: NodeJS.Timeout[] = [];
      const finish = (how: WaitEnd) => {
        if (done) return;
        done = true;
        timers.forEach((t) => clearTimeout(t));
        if (poller) clearInterval(poller);
        e.waiters.delete(onEvent);
        o.signal.removeEventListener('abort', onCancel);
        o.stopSignal?.removeEventListener('abort', onStop);
        o.keepSignal?.removeEventListener('abort', onKeep);
        resolve(how);
      };
      const onEvent = () => {
        if (done) return;
        if (o.onOutput?.()) return finish('ready');
        if (e.closed) finish('ended');
      };
      let polling = false;
      const poll = async () => {
        if (done || polling || !o.onPoll) return;
        polling = true;
        try {
          if (await o.onPoll()) finish('ready');
        } finally {
          polling = false;
        }
      };
      const onCancel = () => finish('cancelled');
      const onStop = () => finish('stopped');
      const onKeep = () => finish('kept');
      e.waiters.add(onEvent);
      o.signal.addEventListener('abort', onCancel, { once: true });
      o.stopSignal?.addEventListener('abort', onStop, { once: true });
      o.keepSignal?.addEventListener('abort', onKeep, { once: true });
      timers.push(setTimeout(() => finish('timeout'), o.timeoutMs));
      const poller = o.onPoll ? setInterval(() => void poll(), PORT_POLL_MS) : undefined;
      if (o.signal.aborted) return onCancel();
      onEvent();
      void poll();
    });
  }

  /** Drops the oldest ended entries beyond MAX_ENTRIES. */
  private prune(): void {
    const ended = [...this.entries.entries()].filter(([, e]) => e.closed).sort((a, b) => (a[1].endedAt ?? 0) - (b[1].endedAt ?? 0));
    while (this.entries.size > MAX_ENTRIES && ended.length) this.entries.delete(ended.shift()![0]);
  }
}

// ---------------------------------------------------------------------------------------------
// Helpers

function keyOf(name: string): string {
  return name.trim().toLowerCase();
}

/** A short name for a process (as given to start_process). */
export function processName(input: unknown): string {
  const name = typeof input === 'string' ? input.trim().replace(/\s+/g, ' ') : '';
  if (!name) throw new Error('The "name" argument is required: a short name for the process, such as "web" or "api".');
  if (name.length > 40 || /[\x00-\x1f"]/.test(name)) throw new Error('Use a short name (up to 40 characters, without quotes), such as "web" or "api".');
  return name;
}

/** What to wait for in the output: "/regex/flags", or plain text (letter case ignored). */
export function waitPattern(input: unknown): RegExp | undefined {
  const text = typeof input === 'string' ? input.trim() : '';
  if (!text) return undefined;
  const slashed = /^\/(.+)\/([imsu]*)$/s.exec(text);
  if (slashed) {
    try {
      return new RegExp(slashed[1], slashed[2]);
    } catch {
      // Not a valid regular expression: searched as text.
    }
  }
  return new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
}

/** The output from absolute position `from` on (as far as it is kept). */
function textFrom(e: Entry, from: number): string {
  const keptStart = e.total - e.kept.length;
  return e.kept.slice(Math.max(0, from - keptStart));
}

/** Keeps the start and the end of a long text; `headShare` of the room goes to the start. */
export function clipMiddle(text: string, maxChars: number, headShare: number): string {
  if (text.length <= maxChars) return text;
  const head = Math.floor(maxChars * headShare);
  const tail = maxChars - head;
  const omitted = text.length - head - tail;
  return `${head ? `${text.slice(0, head)}\n` : ''}…[${omitted} characters not shown]…\n${text.slice(text.length - tail)}`;
}

function clipOneLine(s: string, max: number): string {
  const line = s.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** "3.2s", "45s", "2m 3s", "1h 5m". */
export function duration(ms: number): string {
  const s = ms / 1000;
  if (s < 10) return `${Math.max(0, s).toFixed(1)}s`;
  if (s < 120) return `${Math.round(s)}s`;
  const m = Math.floor(s / 60);
  if (m < 120) return `${m}m ${Math.round(s - m * 60)}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

const LOCAL_URL = /\bhttps?:\/\/(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1?\])(?::\d{1,5})?(?:\/[^\s"'<>`]*)?/gi;

/** Addresses on this computer in a text (0.0.0.0 and [::] written as localhost, which is where they answer). */
export function localUrls(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(LOCAL_URL)) {
    const u = m[0].replace(/[.,;:!?)\]]+$/, '').replace(/^(https?:\/\/)(?:0\.0\.0\.0|\[::\])/i, '$1localhost');
    if (!out.includes(u)) out.push(u);
  }
  return out;
}

/** Whether something accepts connections on this port on this computer (IPv4 or IPv6). */
export async function portOpen(port: number): Promise<boolean> {
  const results = await Promise.all([canConnect('127.0.0.1', port), canConnect('::1', port)]);
  return results.some(Boolean);
}

function canConnect(host: string, port: number, timeoutMs = 800): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

export interface ListeningPort {
  port: number;
  pid: number;
}

/** TCP ports something listens on, with the listening process (empty when this cannot be read). */
export function listeningPorts(platform: NodeJS.Platform = process.platform): Promise<ListeningPort[]> {
  const opts = { windowsHide: true, timeout: 15_000, maxBuffer: 16 * 1024 * 1024 };
  return new Promise((resolve) => {
    if (platform === 'win32') {
      const netstat = path.join(process.env.SystemRoot ?? process.env.SYSTEMROOT ?? 'C:\\Windows', 'System32', 'NETSTAT.EXE');
      execFile(netstat, ['-ano'], opts, (_err, stdout) => resolve(parseNetstat(String(stdout ?? ''))));
      return;
    }
    execFile('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpn'], opts, (err, stdout) => {
      const found = parseLsof(String(stdout ?? ''));
      if (found.length || !err) return resolve(found);
      execFile('ss', ['-ltnpH'], opts, (_e, out) => resolve(parseSs(String(out ?? ''))));
    });
  });
}

/** `netstat -ano` (Windows). A listening row has no remote end (":0"); the state column is translated, so it is not used. */
export function parseNetstat(text: string): ListeningPort[] {
  const out: ListeningPort[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*TCP\s+(\S+)\s+(\S+)\s+\S+\s+(\d+)\s*$/i.exec(line);
    if (!m || !/:0$/.test(m[2])) continue;
    const port = Number(/:(\d+)$/.exec(m[1])?.[1]);
    if (port) out.push({ port, pid: Number(m[3]) });
  }
  return out;
}

/** `lsof -nP -iTCP -sTCP:LISTEN -Fpn`: "p<pid>" lines followed by "n<address>:<port>" lines. */
export function parseLsof(text: string): ListeningPort[] {
  const out: ListeningPort[] = [];
  let pid = 0;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    else if (line.startsWith('n') && pid) {
      const port = Number(/:(\d+)$/.exec(line)?.[1]);
      if (port) out.push({ port, pid });
    }
  }
  return out;
}

/** `ss -ltnpH` (Linux): the local address is the 4th column, the processes are in users:((...,pid=N,...)). */
export function parseSs(text: string): ListeningPort[] {
  const out: ListeningPort[] = [];
  for (const line of text.split(/\r?\n/)) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 5) continue;
    const port = Number(/:(\d+)$/.exec(cols[3])?.[1]);
    if (!port) continue;
    for (const m of line.matchAll(/pid=(\d+)/g)) out.push({ port, pid: Number(m[1]) });
  }
  return out;
}

/** "node.exe (process 1234)" for the programs listening on a port ('' when unknown). */
async function portUsers(port: number): Promise<string> {
  const pids = [...new Set((await listeningPorts()).filter((l) => l.port === port).map((l) => l.pid))];
  if (!pids.length) return '';
  const all = await listProcesses();
  return pids
    .slice(0, 3)
    .map((pid) => `${all.find((p) => p.pid === pid)?.name ?? 'a program'} (process ${pid})`)
    .join(', ');
}
