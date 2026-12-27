import { descendantsOf, listProcesses, ProcessInfo, taskkill } from './processes';

/**
 * The watchdog: a small separate process that stops the programs the agent started when the extension host
 * ends without stopping them itself, because VSCodium crashed or ended the extension host after the 5 seconds
 * it gives an extension to shut down. Windows then ends the shells the extension host started, but not the
 * programs those started (a dev server, a test run); on Linux and macOS nothing ends with it.
 *
 * It reads lines from its input: "+<pid> <startedAt> <group>" when a program starts (group 1: it leads its
 * own process group), "-<pid>" when it ended, "clear" when the extension stopped everything itself. Its input
 * closes when the extension host ends, whichever way: it then stops what it still has, and exits.
 */

export interface Watched {
  startedAt: number;
  group: boolean;
}

export function applyLine(line: string, watched: Map<number, Watched>): void {
  const add = /^\+(\d+) (\d+) ([01])$/.exec(line);
  if (add) {
    watched.set(Number(add[1]), { startedAt: Number(add[2]), group: add[3] === '1' });
    return;
  }
  const end = /^-(\d+)$/.exec(line);
  if (end) watched.delete(Number(end[1]));
  else if (line === 'clear') watched.clear();
}

/**
 * The processes to end on Windows: each watched program that still runs and is the same process (started
 * when it was; a later process may have its number), and what it started, found by parent ids and start
 * times like when the extension stops a command itself.
 */
export function windowsTargets(all: ProcessInfo[], watched: Map<number, Watched>): number[] {
  const pids = new Set<number>();
  for (const [pid, w] of watched) {
    const self = all.find((p) => p.pid === pid);
    if (self?.created && Math.abs(self.created - w.startedAt) < 10_000) pids.add(pid);
    for (const p of descendantsOf(all, pid, w.startedAt, 'win32')) pids.add(p.pid);
  }
  return [...pids];
}

async function stopWatched(watched: Map<number, Watched>): Promise<void> {
  if (!watched.size) return;
  if (process.platform === 'win32') {
    await taskkill(windowsTargets(await listProcesses(), watched));
    return;
  }
  const signal = (pid: number, w: Watched, sig: NodeJS.Signals) => {
    try {
      process.kill(w.group ? -pid : pid, sig);
    } catch {
      // Already gone.
    }
  };
  for (const [pid, w] of watched) signal(pid, w, 'SIGTERM');
  await new Promise((r) => setTimeout(r, 500));
  for (const [pid, w] of watched) signal(pid, w, 'SIGKILL');
}

function main(): void {
  const watched = new Map<number, Watched>();
  let buffer = '';
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    void stopWatched(watched)
      .catch(() => undefined)
      .finally(() => process.exit(0));
  };
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk: string) => {
    buffer += chunk;
    for (let i = buffer.indexOf('\n'); i >= 0; i = buffer.indexOf('\n')) {
      applyLine(buffer.slice(0, i).trim(), watched);
      buffer = buffer.slice(i + 1);
    }
  });
  process.stdin.on('end', stop);
  process.stdin.on('close', stop);
  process.stdin.on('error', stop);
}

if (require.main === module) main();
