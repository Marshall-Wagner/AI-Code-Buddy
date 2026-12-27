/** Background processes (start_process, read_process, stop_process) against a small real web server. */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import { tempDir } from './tempDirs';
import { AddressInfo } from 'node:net';
import {
  clipMiddle,
  duration,
  localUrls,
  parseLsof,
  parseNetstat,
  parseSs,
  portOpen,
  ProcessManager,
  processName,
  waitPattern,
} from '../agent/backgroundProcesses';

/**
 * A web app: "starting up", then after 300 ms it serves a page on 127.0.0.1:<port> and prints its address
 * (mode "quiet": prints nothing; "crash": exits with code 2 soon after; "fail": exits with code 3 at once).
 * It prints "tick N" every 400 ms.
 */
const APP = `
const http = require('http');
const port = Number(process.argv[2]);
const mode = process.argv[3] || 'text';
process.stdout.on('error', () => {});
if (mode === 'fail') { console.error('config missing'); process.exit(3); }
console.log('starting up');
setTimeout(() => {
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end('<html><head><title>Test app</title></head><body><h1>Hello from the app</h1></body></html>');
  });
  server.on('error', (e) => { console.error('listen failed: ' + e.code); process.exit(1); });
  server.listen(port, '127.0.0.1', () => {
    if (mode !== 'quiet') console.log('Local: http://localhost:' + port + '/');
    if (mode === 'crash') setTimeout(() => { console.error('boom'); process.exit(2); }, 300);
  });
}, 300);
let n = 0;
setInterval(() => console.log('tick ' + ++n), 400);
`;

const dir = tempDir('acb-processes-');
const app = path.join(dir, 'app.js');
fs.writeFileSync(app, APP);
const cmd = (port: number, mode = 'text') => `node "${app}" ${port} ${mode}`;
const signal = new AbortController().signal;
const base = { cwd: dir, shell: '', timeoutMs: 30_000, maxChars: 20_000, signal };
const managers: ProcessManager[] = [];

after(async () => {
  await Promise.all(managers.map((m) => m.stopAll()));
});

function manager(onChange?: () => void): ProcessManager {
  const m = new ProcessManager(onChange);
  managers.push(m);
  return m;
}

async function freePort(): Promise<number> {
  const srv = net.createServer();
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as AddressInfo).port;
  await new Promise((r) => srv.close(r));
  return port;
}

async function within(ms: number, fn: () => boolean, what: string): Promise<void> {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

const read = (m: ProcessManager, o: { name?: string; waitFor?: RegExp; tail?: number; timeoutMs?: number } = {}) =>
  m.read({ timeoutMs: 10_000, maxChars: 20_000, signal, ...o });

test('listening ports are read from netstat (any language), lsof and ss', () => {
  const netstat = [
    'Active Connections',
    '  Proto  Local Address          Foreign Address        State           PID',
    '  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1100',
    '  TCP    127.0.0.1:5173         0.0.0.0:0              ABHÖREN         4242',
    '  TCP    127.0.0.1:50001        127.0.0.1:5173         ESTABLISHED     999',
    '  TCP    192.168.1.5:50002      140.82.112.4:80        ESTABLISHED     998',
    '  TCP    [::]:8080              [::]:0                 LISTENING       77',
    '  UDP    0.0.0.0:5353           *:*                                    55',
  ].join('\r\n');
  assert.deepEqual(parseNetstat(netstat), [
    { port: 135, pid: 1100 },
    { port: 5173, pid: 4242 },
    { port: 8080, pid: 77 },
  ]);
  assert.deepEqual(parseLsof('p123\nf20\nn*:3000\np456\nn127.0.0.1:5173\nn[::1]:5173\n'), [
    { port: 3000, pid: 123 },
    { port: 5173, pid: 456 },
    { port: 5173, pid: 456 },
  ]);
  assert.deepEqual(parseSs('LISTEN 0 511 *:3000 *:* users:(("node",pid=321,fd=20),("node",pid=322,fd=20))\nLISTEN 0 128 127.0.0.1:631 0.0.0.0:*\n'), [
    { port: 3000, pid: 321 },
    { port: 3000, pid: 322 },
  ]);
});

test('addresses, wait patterns, names and durations', () => {
  assert.deepEqual(localUrls('  ➜  Local:   http://localhost:5173/\n  ➜  Network: http://192.168.1.5:5173/'), ['http://localhost:5173/']);
  assert.deepEqual(localUrls('Responding at http://0.0.0.0:8080. Also (http://127.0.0.1:9000/api), http://[::]:3000'), [
    'http://localhost:8080',
    'http://127.0.0.1:9000/api',
    'http://localhost:3000',
  ]);
  assert.ok(waitPattern('local:')!.test('  Local: http://localhost'), 'plain text ignores letter case');
  assert.ok(waitPattern('Started App (')!.test('Started App (in 2s)'), 'plain text is not a regular expression');
  assert.ok(waitPattern('/compiled \\d+ files/')!.test('compiled 12 files'));
  assert.equal(waitPattern('  '), undefined);
  assert.equal(processName('  dev   server '), 'dev server');
  assert.throws(() => processName(''), /"name" argument is required/);
  assert.throws(() => processName('a"b'), /short name/);
  assert.equal(duration(3_240), '3.2s');
  assert.equal(duration(45_000), '45s');
  assert.equal(duration(123_000), '2m 3s');
  assert.equal(clipMiddle('abcdefghij', 4, 0.5), 'ab\n…[6 characters not shown]…\nij');
});

test('start_process waits for its text, read_process shows new output, stop_process stops it; its port is known as its own', async () => {
  let changes = 0;
  const m = manager(() => changes++);
  const port = await freePort();
  const r = await m.start({ ...base, name: 'web', command: cmd(port), waitFor: waitPattern('local:') });
  assert.match(r.output, /^Started "web": node /);
  assert.match(r.output, /\nReady after [\d.]+s: "Local:" appeared in its output\.\n/);
  assert.match(r.output, new RegExp(`Addresses in its output: http://localhost:${port}/`));
  assert.match(r.output, /Output so far:\nstarting up/);
  assert.match(r.output, /Use read_process to see its new output/);
  assert.deepEqual(
    m.running().map((p) => [p.name, p.urls]),
    [['web', [`http://localhost:${port}/`]]],
  );
  assert.ok(changes >= 1, 'the chat is told');

  // One process per name (letter case ignored) while it runs.
  assert.throws(() => m.checkCanStart('WEB'), /A process named "web" is already running/);

  // Its port is its own (found through the system's list of listening ports); other addresses are not.
  assert.equal(await m.ownerOfUrl(`http://localhost:${port}/`), 'web');
  assert.equal(await m.ownerOfUrl(`http://127.0.0.1:${port}/x`), 'web');
  assert.equal(await m.ownerOfUrl(`http://localhost:${await freePort()}/`), undefined);
  assert.equal(await m.ownerOfUrl(`http://192.168.1.20:${port}/`), undefined, 'only this computer');

  // New output, after waiting for text in it; then the last lines; then the list.
  const fresh = await read(m, { name: 'web', waitFor: waitPattern('tick') });
  assert.match(fresh, /^"web" is running \(node /);
  assert.match(fresh, /\n"tick" appeared after [\d.]+s\./);
  assert.match(fresh, /New output:\n[\s\S]*tick \d+/);
  assert.doesNotMatch(fresh, /starting up/, 'only what is new');
  assert.match(await read(m, { name: 'web', tail: 1 }), /Its last 1 line:\ntick \d+$/);
  assert.match(await read(m), /^- "web": running for [\d.]+s: node /);
  assert.match(m.runningNote(), /^\[Background processes started earlier are still running: "web" \(node .*, http:\/\/localhost:\d+\/\)/);

  // Stopping ends it and what it started; no note is needed since the model stopped it.
  assert.match(await m.stop('web', 'agent'), /^Stopped "web" \(node /);
  assert.equal(await portOpen(port), false, 'the server is gone');
  assert.deepEqual(m.running(), []);
  assert.deepEqual(m.takeEndNotes(), []);
  assert.equal(m.runningNote(), '');
  // It stays readable after it ended, and the name is free again.
  assert.match(await read(m, { name: 'web' }), /^"web" has ended \(stopped\): exit code /);
  m.checkCanStart('web');
  await assert.rejects(read(m, { name: 'nope' }), /No background process is named "nope"\. There are: "web"\./);
});

test('ready by port; a start that fails; a port already in use; a crash and the user\'s Stop are told once', async () => {
  const m = manager();
  const port = await freePort();
  const quiet = await m.start({ ...base, name: 'quiet', command: cmd(port, 'quiet'), port });
  assert.match(quiet.output, new RegExp(`\\nReady after [\\d.]+s: port ${port} accepts connections\\.\\n`));
  assert.equal(await m.ownerOfPort(port), 'quiet');

  // Another program on the same port: the port was taken before, so it cannot be the ready signal.
  const second = await m.start({ ...base, name: 'second', command: cmd(port), port, timeoutMs: 15_000 });
  assert.match(second.output, new RegExp(`Note: port ${port} was already in use before the start`));
  assert.match(second.output, /It ended after [\d.]+s with exit code \d+, so it is not running\./);
  assert.match(second.output, /listen failed: EADDRINUSE/);

  // A program that fails at once.
  const bad = await m.start({ ...base, name: 'bad', command: cmd(port, 'fail'), waitFor: waitPattern('Local:') });
  assert.match(bad.output, /It ended after [\d.]+s with exit code \d+, so it is not running\./);
  assert.match(bad.output, /config missing/);
  assert.doesNotMatch(bad.output, /Use read_process/);
  assert.deepEqual(m.takeEndNotes(), [], 'the start already said so');

  // A crash later is told once, with the next step.
  const crashPort = await freePort();
  await m.start({ ...base, name: 'crashy', command: cmd(crashPort, 'crash'), waitFor: waitPattern('Local:') });
  await within(15_000, () => !m.running().some((p) => p.name === 'crashy'), 'the crash');
  const notes = m.takeEndNotes();
  assert.equal(notes.length, 1);
  assert.match(notes[0], /^Note: the background process "crashy" \(node .*\) ended by itself with exit code \d+\. read_process shows its last output\.$/);
  assert.deepEqual(m.takeEndNotes(), []);
  assert.match(await read(m, { name: 'crashy' }), /^"crashy" has ended: exit code \d+[\s\S]*boom/);

  // The user's Stop in the chat.
  await m.stop('quiet', 'user');
  assert.deepEqual(m.takeEndNotes(), [`Note: the user stopped the background process "quiet" (${cmd(port, 'quiet')}).`]);
});

test('while it starts: Stop stops it, Continue goes on without waiting, a stopped task stops it, a time limit ends the wait', async () => {
  const m = manager();
  const later = (c: AbortController) => setTimeout(() => c.abort(), 1_500);

  const stop = new AbortController();
  later(stop);
  const stopped = await m.start({ ...base, name: 'a', command: cmd(await freePort(), 'quiet'), waitFor: waitPattern('never'), stopSignal: stop.signal });
  assert.match(stopped.output, /\nThe user stopped it while it was starting\.\n/);
  assert.deepEqual(m.running(), []);

  const keep = new AbortController();
  later(keep);
  const kept = await m.start({ ...base, name: 'b', command: cmd(await freePort(), 'quiet'), waitFor: waitPattern('never'), keepSignal: keep.signal });
  assert.match(kept.output, /The user chose to go on without waiting until it is ready; it keeps running\./);
  assert.deepEqual(m.running().map((p) => p.name), ['b']);

  const cancel = new AbortController();
  later(cancel);
  const cancelled = await m.start({ ...base, name: 'c', command: cmd(await freePort(), 'quiet'), waitFor: waitPattern('never'), signal: cancel.signal });
  assert.match(cancelled.output, /The task was stopped, so the process was stopped too\./);

  const slow = await m.start({ ...base, name: 'd', command: cmd(await freePort(), 'quiet'), waitFor: waitPattern('never'), timeoutMs: 2_000 });
  assert.match(slow.output, /Not ready after [\d.]+s: "never" has not appeared in its output yet\. It keeps running/);

  // Nothing to wait for: it waits until the program shows its address.
  const plain = await m.start({ ...base, name: 'e', command: cmd(await freePort()) });
  assert.match(plain.output, /Running: it showed an address on this computer after [\d.]+s\./);

  await m.stopAll();
  assert.deepEqual(m.running(), []);
});

test('watchdog: what it is told, and on Windows only processes that are still the ones started (a reused number is left alone)', () => {
  const { applyLine, windowsTargets } = require('../agent/watchdog') as typeof import('../agent/watchdog');
  const watched = new Map<number, { startedAt: number; group: boolean }>();
  applyLine('+100 1000000 1', watched);
  applyLine('+200 1000000 0', watched);
  applyLine('-200', watched);
  applyLine('not a line it knows', watched);
  assert.deepEqual([...watched.keys()], [100]);
  const t = 1_000_000;
  const running = [
    { pid: 100, ppid: 1, created: t + 20, name: 'pwsh.exe' },
    { pid: 101, ppid: 100, created: t + 300, name: 'node.exe' },
    { pid: 102, ppid: 101, created: t + 400, name: 'node.exe' },
    { pid: 7, ppid: 1, created: t - 60_000, name: 'other.exe' },
  ];
  assert.deepEqual(windowsTargets(running, watched).sort(), [100, 101, 102]);
  // The shell ended, and later another program got its number: that one and what it started stay.
  const reused = [
    { pid: 100, ppid: 1, created: t + 120_000, name: 'someone-else.exe' },
    { pid: 103, ppid: 100, created: t + 121_000, name: 'started-by-someone-else.exe' },
    { pid: 101, ppid: 100, created: t + 300, name: 'node.exe' },
  ];
  assert.deepEqual(windowsTargets(reused, watched), [101]);
  applyLine('clear', watched);
  assert.equal(watched.size, 0);
});

test('VSCodium ending the extension host without shutting the extension down: the watchdog stops the programs it started', { timeout: 90_000 }, async () => {
  const { execFileSync, spawn } = require('node:child_process') as typeof import('node:child_process');
  // A shell starts A, which starts B; both keep running (like npm starting a dev server).
  const tree = path.join(dir, 'tree.js');
  fs.writeFileSync(
    tree,
    "const { spawn } = require('child_process'); process.stdout.on('error', () => {}); console.log('PID ' + process.argv[2] + ' ' + process.pid);" +
      " if (process.argv[2] === 'A') spawn(process.execPath, [__filename, 'B'], { stdio: 'inherit' }); setInterval(() => {}, 1e9);",
  );
  // A stand-in for the extension host: starts them as a background process, then just waits.
  const host = path.join(dir, 'host.js');
  fs.writeFileSync(
    host,
    [
      `const { ProcessManager } = require(${JSON.stringify(path.join(__dirname, '..', 'agent', 'backgroundProcesses.js'))});`,
      'const m = new ProcessManager();',
      `m.start({ name: 'tree', command: ${JSON.stringify(`node "${tree}" A`)}, cwd: ${JSON.stringify(dir)}, shell: '', waitFor: /PID B \\d+/, timeoutMs: 30000, maxChars: 10000, signal: new AbortController().signal })`,
      "  .then(() => console.log('READY ' + m.outputOf('tree').text.replace(/\\s+/g, ' ')), (e) => console.log('FAILED ' + e.message));",
      'setInterval(() => {}, 1e9);',
    ].join('\n'),
  );
  const child = spawn(process.execPath, [host], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  child.stdout!.on('data', (b: Buffer) => (out += b.toString()));
  await within(40_000, () => /READY|FAILED/.test(out), 'the programs to start');
  assert.match(out, /READY/);
  const pids = [...out.matchAll(/PID [AB] (\d+)/g)].map((m) => Number(m[1]));
  assert.equal(pids.length, 2, out);
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  assert.ok(pids.every(alive));
  // Ended at once, without deactivate: as when VSCodium crashes or ends a stuck extension host.
  if (process.platform === 'win32') execFileSync(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/F', '/PID', String(child.pid)], { stdio: 'ignore' });
  else child.kill('SIGKILL');
  try {
    await within(30_000, () => pids.every((p) => !alive(p)), 'the watchdog to stop the programs');
  } finally {
    for (const p of pids) if (alive(p)) process.kill(p);
  }
});
