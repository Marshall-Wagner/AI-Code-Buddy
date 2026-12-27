import { ChildProcess, spawn } from 'child_process';
import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import type { Readable, Writable } from 'stream';
import { StringDecoder } from 'string_decoder';
import { killTree, trackCommand } from './processes';
import { isPrivateHost } from './webFetch';

/**
 * check_page: opens a page in a hidden (headless) Edge or Chrome, so its JavaScript runs, optionally clicks and
 * types, and reports what a user would see: the visible text, the controls, console errors, failed requests and,
 * if wanted, a screenshot. The browser runs with a fresh profile in a temporary folder (never the user's own) and
 * is driven over a pipe with the DevTools protocol, not over a network port another program could use.
 */

export interface Browser {
  path: string;
  name: string;
}

/** Edge, Chrome or Chromium: the configured one, else the first installed. */
export function findBrowser(setting: string, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, exists: (p: string) => boolean = fs.existsSync): Browser | undefined {
  const configured = setting.trim();
  if (configured) return exists(configured) ? { path: configured, name: browserName(configured) } : undefined;
  const candidates: string[] = [];
  if (platform === 'win32') {
    for (const base of [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA]) {
      if (!base) continue;
      candidates.push(path.win32.join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
    }
    for (const base of [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA]) {
      if (!base) continue;
      candidates.push(path.win32.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'), path.win32.join(base, 'Chromium', 'Application', 'chrome.exe'));
    }
  } else if (platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    );
  } else {
    for (const dir of (env.PATH ?? '').split(':')) {
      if (!dir) continue;
      for (const exe of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'microsoft-edge-stable']) candidates.push(path.posix.join(dir, exe));
    }
  }
  const found = candidates.find((c) => exists(c));
  return found ? { path: found, name: browserName(found) } : undefined;
}

function browserName(file: string): string {
  const base = path.basename(file).toLowerCase();
  if (base.includes('edge')) return 'Microsoft Edge';
  if (base.includes('chromium')) return 'Chromium';
  if (base.includes('chrome')) return 'Google Chrome';
  return path.basename(file);
}

// ---------------------------------------------------------------------------------------------
// Actions

export type PageAction =
  | { kind: 'click'; target: string; raw: string }
  | { kind: 'fill'; target: string; text: string; raw: string }
  | { kind: 'select'; target: string; text: string; raw: string }
  | { kind: 'press'; key: string; raw: string }
  | { kind: 'wait'; ms: number; raw: string }
  | { kind: 'wait_for'; text: string; raw: string }
  | { kind: 'goto'; url: string; raw: string };

/** One step as the model writes it: "click text=Add", "fill #name | Alice", "press Enter", "wait 500", ... */
export function parseAction(raw: string): PageAction {
  const m = /^\s*([a-z_]+)\s*([\s\S]*)$/i.exec(raw);
  const verb = (m?.[1] ?? '').toLowerCase();
  const rest = (m?.[2] ?? '').trim();
  const split = () => {
    const bar = rest.indexOf('|');
    if (bar < 0) throw new Error(`"${raw}": write it as "${verb} <selector or text=Label> | <text>".`);
    return { target: rest.slice(0, bar).trim(), text: rest.slice(bar + 1).trim() };
  };
  const need = (v: string, what: string) => {
    if (!v) throw new Error(`"${raw}": ${what} is missing.`);
    return v;
  };
  switch (verb) {
    case 'click':
    case 'tap':
      return { kind: 'click', target: need(rest, 'what to click'), raw };
    case 'fill':
    case 'type': {
      const s = split();
      return { kind: 'fill', target: need(s.target, 'the field'), text: s.text, raw };
    }
    case 'select': {
      const s = split();
      return { kind: 'select', target: need(s.target, 'the dropdown'), text: need(s.text, 'the option'), raw };
    }
    case 'press':
      return { kind: 'press', key: need(rest, 'the key'), raw };
    case 'wait': {
      const w = /^(\d+(?:\.\d+)?)\s*(ms|s)?$/i.exec(rest);
      if (!w) throw new Error(`"${raw}": write it as "wait 500" (milliseconds) or "wait 2s".`);
      const ms = Number(w[1]) * (w[2]?.toLowerCase() === 's' ? 1000 : 1);
      return { kind: 'wait', ms: Math.min(10_000, ms), raw };
    }
    case 'wait_for':
    case 'waitfor':
      return { kind: 'wait_for', text: need(rest, 'the text'), raw };
    case 'goto':
    case 'open':
    case 'navigate':
      return { kind: 'goto', url: need(rest, 'the address'), raw };
    default:
      throw new Error(`"${raw}": unknown step. Use click, fill, select, press, wait, wait_for or goto.`);
  }
}

const KEYS: Record<string, { key: string; code: string; keyCode: number; text?: string }> = {
  enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  esc: { key: 'Escape', code: 'Escape', keyCode: 27 },
  backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  arrowup: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  arrowdown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  arrowright: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  up: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  down: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  left: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  right: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  home: { key: 'Home', code: 'Home', keyCode: 36 },
  end: { key: 'End', code: 'End', keyCode: 35 },
  pageup: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  pagedown: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
};

// ---------------------------------------------------------------------------------------------
// The DevTools protocol over a pipe (messages are JSON, each ended by a NUL character)

type Listener = (method: string, params: any, sessionId?: string) => void;

class Cdp {
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private readonly listeners: Listener[] = [];
  private buffer = '';
  private closedWith?: Error;

  constructor(
    private readonly input: Writable,
    output: Readable,
  ) {
    const decoder = new StringDecoder('utf8');
    output.on('data', (chunk: Buffer) => {
      this.buffer += decoder.write(chunk);
      for (let end = this.buffer.indexOf('\0'); end >= 0; end = this.buffer.indexOf('\0')) {
        const raw = this.buffer.slice(0, end);
        this.buffer = this.buffer.slice(end + 1);
        this.handle(raw);
      }
    });
    output.on('close', () => this.close(new Error('The browser closed.')));
    input.on('error', () => this.close(new Error('The browser closed.')));
  }

  send(method: string, params: Record<string, unknown> = {}, sessionId?: string, timeoutMs = 30_000): Promise<any> {
    if (this.closedWith) return Promise.reject(this.closedWith);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`The browser did not answer (${method}) within ${Math.round(timeoutMs / 1000)}s.`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.input.write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
    });
  }

  on(fn: Listener): void {
    this.listeners.push(fn);
  }

  close(e: Error): void {
    if (this.closedWith) return;
    this.closedWith = e;
    for (const p of this.pending.values()) p.reject(e);
    this.pending.clear();
  }

  private handle(raw: string): void {
    let msg: any;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (typeof msg.id === 'number') {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message ?? 'The browser refused a command.'));
      else p.resolve(msg.result ?? {});
    } else if (typeof msg.method === 'string') {
      for (const fn of this.listeners) {
        try {
          fn(msg.method, msg.params ?? {}, msg.sessionId);
        } catch {
          // A listener's problem is not the page's.
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------------------------
// In the page

/** Finds an element by CSS selector or by "text=Label" and does a step on it; returns plain JSON. */
const ACT = String.raw`(kind, target, text) => {
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const visible = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const tidy = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const labelOf = (el) => el.getAttribute('aria-label') || (el.labels && el.labels[0] && el.labels[0].innerText) || el.getAttribute('placeholder') ||
    (el.tagName === 'INPUT' && /^(button|submit|reset)$/.test(el.type) ? el.value : '') || (el.tagName === 'SELECT' ? el.getAttribute('name') : el.innerText) ||
    el.getAttribute('title') || el.getAttribute('alt') || '';
  const describe = (el) => {
    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute('role');
    const kindName = tag === 'input' ? 'input ' + (el.type || 'text') : role || tag;
    const label = tidy(labelOf(el)).slice(0, 60);
    return kindName + (label ? ' "' + label + '"' : '');
  };
  let el = null;
  if (target.startsWith('text=')) {
    const want = norm(target.slice(5));
    const interactive = 'button, a, input, textarea, select, summary, label, [role=button], [role=link], [role=tab], [role=menuitem], [role=checkbox], [role=option], [onclick], [tabindex]';
    const pools = [[...document.querySelectorAll(interactive)], [...document.querySelectorAll('body *')]];
    for (const pool of pools) {
      const shown = pool.filter(visible);
      el = shown.find((e) => norm(labelOf(e)) === want) || shown.find((e) => norm(labelOf(e)).includes(want));
      if (el) break;
    }
    // The smallest element with that text (not a container around it).
    if (el) { let inner = [...el.querySelectorAll('*')].filter(visible).find((e) => norm(labelOf(e)) === norm(labelOf(el))); if (inner && kind !== 'click') el = inner; }
    if (el && el.tagName === 'LABEL' && el.control) el = el.control;
  } else {
    try { el = document.querySelector(target); } catch (e) { return { error: 'not a valid CSS selector' }; }
  }
  if (!el) return { error: 'no element matches' };
  el.scrollIntoView({ block: 'center', inline: 'center' });
  if (kind === 'click') {
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, desc: describe(el), disabled: !!el.disabled || el.getAttribute('aria-disabled') === 'true', hidden: !visible(el) };
  }
  if (kind === 'fill') {
    let input = el;
    if (!/^(INPUT|TEXTAREA)$/.test(input.tagName) && !input.isContentEditable) input = el.querySelector('input, textarea, [contenteditable=true]') || el;
    input.focus();
    if ('value' in input) {
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value');
      if (setter && setter.set) setter.set.call(input, ''); else input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    } else if (input.isContentEditable) {
      document.execCommand('selectAll'); document.execCommand('delete');
    }
    return { desc: describe(input), focused: document.activeElement === input };
  }
  if (kind === 'select') {
    const sel = el.tagName === 'SELECT' ? el : el.querySelector('select');
    if (!sel) return { error: 'it is not a dropdown' };
    const options = [...sel.options];
    const opt = options.find((o) => norm(o.label) === norm(text) || o.value === text) || options.find((o) => norm(o.label).includes(norm(text)));
    if (!opt) return { error: 'no option "' + text + '" (it has: ' + options.slice(0, 12).map((o) => o.label).join(', ') + ')' };
    sel.value = opt.value;
    sel.dispatchEvent(new Event('input', { bubbles: true }));
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return { desc: describe(sel) + ' set to "' + opt.label + '"' };
  }
  return { error: 'unknown step' };
}`;

/** The visible controls with a selector that finds each again. */
const CONTROLS = String.raw`(() => {
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const visible = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const out = [];
  for (const el of document.querySelectorAll('a[href], button, input, select, textarea, [role=button], [role=link], [role=checkbox], [role=tab], [role=menuitem], [contenteditable=true]')) {
    if (out.length >= 40) break;
    if (!visible(el) || (el.type === 'hidden')) continue;
    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute('role');
    const kind = tag === 'input' ? 'input ' + (el.type || 'text') : role || (tag === 'a' ? 'link' : tag);
    const label = norm(el.getAttribute('aria-label') || (el.labels && el.labels[0] && el.labels[0].innerText) || el.getAttribute('placeholder') ||
      (tag === 'input' && /^(button|submit|reset)$/.test(el.type) ? el.value : '') || (tag === 'select' ? '' : el.innerText) || el.getAttribute('title') || el.getAttribute('name') || '').slice(0, 60);
    const testId = el.getAttribute('data-testid') || el.getAttribute('data-test');
    const selector = el.id && /^[A-Za-z][\w-]*$/.test(el.id) ? '#' + el.id : testId ? '[data-testid="' + testId + '"]' : el.getAttribute('name') ? tag + '[name="' + el.getAttribute('name') + '"]' : label ? 'text=' + label : '';
    const value = /^(input|textarea|select)$/.test(tag) && !/^(button|submit|reset|checkbox|radio)$/.test(el.type) ? norm(el.value).slice(0, 40) : undefined;
    out.push({ kind, label, selector, disabled: !!el.disabled || el.getAttribute('aria-disabled') === 'true', value, checked: el.type === 'checkbox' || el.type === 'radio' ? el.checked : undefined });
  }
  return out;
})()`;

// ---------------------------------------------------------------------------------------------
// The check

export interface PageCheckOptions {
  url: string;
  actions: PageAction[];
  waitFor?: string;
  mobile?: boolean;
  screenshot: boolean;
  browser: Browser;
  /** For loading and for each wait. */
  timeoutMs: number;
  signal: AbortSignal;
  maxTextChars: number;
  /** A public page: requests to this computer or the local network are blocked. */
  blockLocalNetwork: boolean;
}

export interface PageCheckResult {
  report: string;
  screenshot?: Buffer;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function checkPage(o: PageCheckOptions): Promise<PageCheckResult> {
  const [width, height] = o.mobile ? [390, 844] : [1280, 800];
  const profile = await fsp.mkdtemp(path.join(os.tmpdir(), 'ai-code-buddy-browser-'));
  let child: ChildProcess | undefined;
  let stderr = '';
  // The browser with the helper processes it started (renderer, GPU, crash handler), not just its main process.
  const stopBrowser = () => {
    if (child && child.exitCode === null && child.signalCode === null) void killTree(child);
  };
  o.signal.addEventListener('abort', stopBrowser, { once: true });
  // Never longer than this in all, whatever the page does.
  const hardStop = setTimeout(stopBrowser, Math.max(60_000, o.timeoutMs * (3 + o.actions.length)));
  try {
    child = spawn(
      o.browser.path,
      [
        '--headless=new',
        '--remote-debugging-pipe',
        `--user-data-dir=${profile}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-extensions',
        '--disable-sync',
        '--disable-background-networking',
        '--disable-component-update',
        '--disable-default-apps',
        '--disable-features=Translate,MediaRouter,OptimizationHints',
        '--mute-audio',
        '--hide-scrollbars',
        `--window-size=${width},${height}`,
        'about:blank',
      ],
      { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'], windowsHide: true },
    );
    // Stopped with VS Code if it closes during the check.
    trackCommand(child, Date.now(), false);
    const started = new Promise<void>((resolve, reject) => {
      child!.once('error', (e) => reject(new Error(`${o.browser.name} could not be started: ${e.message}`)));
      child!.once('spawn', () => resolve());
    });
    child.stderr?.on('data', (b: Buffer) => {
      if (stderr.length < 4000) stderr += b.toString('utf8');
    });
    await started;
    const cdp = new Cdp(child.stdio[3] as Writable, child.stdio[4] as Readable);
    child.once('exit', () => cdp.close(new Error(`${o.browser.name} closed unexpectedly.${stderr.trim() ? ` ${stderr.trim().split('\n').pop()}` : ''}`)));
    return await runCheck(cdp, o, width, height);
  } catch (e) {
    if (o.signal.aborted) throw new Error('The page check was stopped.');
    throw e;
  } finally {
    clearTimeout(hardStop);
    o.signal.removeEventListener('abort', stopBrowser);
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = new Promise((r) => child!.once('exit', r));
      try {
        (child.stdio[3] as Writable).write(`${JSON.stringify({ id: 999999, method: 'Browser.close', params: {} })}\0`);
      } catch {
        // Already gone.
      }
      await Promise.race([exited, sleep(3000)]);
      if (child.exitCode === null && child.signalCode === null) {
        await killTree(child);
        await Promise.race([exited, sleep(2000)]);
      }
    }
    // The browser may hold its files a moment after it ended.
    await fsp.rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() => undefined);
  }
}

async function runCheck(cdp: Cdp, o: PageCheckOptions, width: number, height: number): Promise<PageCheckResult> {
  const version = await cdp.send('Browser.getVersion', {}, undefined, 30_000);
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const s = (method: string, params: Record<string, unknown> = {}, timeoutMs?: number) => cdp.send(method, params, sessionId, timeoutMs);

  const requests = new Map<string, { url: string; method: string }>();
  let inflight = 0;
  // The tab's main frame has the tab's id.
  let mainFrame = String(targetId);
  let lastNetwork = Date.now();
  const consoleLines: string[] = [];
  const pageErrors: string[] = [];
  const failed: string[] = [];
  const blocked: string[] = [];
  const dialogs: string[] = [];
  let logCount = 0;
  let mainLoader = '';
  let mainStatus: number | undefined;
  let loading = false;
  const push = (list: string[], line: string) => {
    if (!list.includes(line) && list.length < 50) list.push(line);
  };

  cdp.on((method, p, sid) => {
    if (sid !== sessionId) return;
    switch (method) {
      case 'Network.requestWillBeSent':
        if (!requests.has(p.requestId)) inflight++;
        requests.set(p.requestId, { url: p.request.url, method: p.request.method });
        lastNetwork = Date.now();
        break;
      case 'Network.responseReceived': {
        const req = requests.get(p.requestId);
        if (p.type === 'Document' && p.frameId === mainFrame) mainStatus = p.response.status;
        // The browser asks for a favicon on its own: not the page's doing.
        if (p.response.status >= 400 && !/\/favicon\.ico(\?|$)/.test(p.response.url)) push(failed, `${req?.method ?? 'GET'} ${p.response.url}: HTTP ${p.response.status}${p.response.statusText ? ` ${p.response.statusText}` : ''}`);
        break;
      }
      case 'Network.loadingFinished':
        inflight = Math.max(0, inflight - 1);
        lastNetwork = Date.now();
        break;
      case 'Network.loadingFailed': {
        inflight = Math.max(0, inflight - 1);
        lastNetwork = Date.now();
        const req = requests.get(p.requestId);
        if (!p.canceled && req && !/\/favicon\.ico(\?|$)/.test(req.url) && !/BlockedByClient/i.test(String(p.blockedReason ?? ''))) push(failed, `${req.method} ${req.url}: ${p.errorText}${p.blockedReason ? ` (blocked: ${p.blockedReason})` : ''}`);
        break;
      }
      case 'Runtime.consoleAPICalled': {
        if (p.type !== 'error' && p.type !== 'warning' && p.type !== 'assert') {
          logCount++;
          break;
        }
        const text = (p.args ?? []).map((a: any) => (a.value !== undefined ? (typeof a.value === 'string' ? a.value : JSON.stringify(a.value)) : (a.description ?? a.unserializableValue ?? a.type))).join(' ');
        const frame = p.stackTrace?.callFrames?.[0];
        push(consoleLines, `${p.type === 'warning' ? 'warning' : 'error'}: ${clip(text, 300)}${frame?.url ? ` (${frame.url}:${frame.lineNumber + 1})` : ''}`);
        break;
      }
      case 'Runtime.exceptionThrown':
        push(pageErrors, describeException(p.exceptionDetails));
        break;
      case 'Log.entryAdded':
        // Network problems come from the network events above; the rest (CSP, deprecations, ...) is kept.
        if ((p.entry.level === 'error' || p.entry.level === 'warning') && p.entry.source !== 'network') {
          push(consoleLines, `${p.entry.level}: ${clip(p.entry.text, 300)}${p.entry.url ? ` (${p.entry.url})` : ''}`);
        }
        break;
      case 'Page.frameStartedLoading':
        if (!mainFrame || p.frameId === mainFrame) loading = true;
        break;
      case 'Page.loadEventFired':
        loading = false;
        break;
      case 'Page.frameNavigated':
        if (!p.frame.parentId) {
          mainFrame = p.frame.id;
          mainLoader = p.frame.loaderId;
        }
        break;
      case 'Page.javascriptDialogOpening':
        push(dialogs, `${p.type}: ${clip(p.message, 200)}`);
        void s('Page.handleJavaScriptDialog', { accept: true, promptText: '' }).catch(() => undefined);
        break;
      case 'Fetch.requestPaused':
        // Only active for public pages: they may not reach into the user's own network.
        if (isPrivateHost(p.request.url)) {
          push(blocked, p.request.url);
          void s('Fetch.failRequest', { requestId: p.requestId, errorReason: 'BlockedByClient' }).catch(() => undefined);
        } else {
          void s('Fetch.continueRequest', { requestId: p.requestId }).catch(() => undefined);
        }
        break;
    }
  });

  await Promise.all([s('Page.enable'), s('Runtime.enable'), s('Network.enable'), s('Log.enable')]);
  await s('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: !!o.mobile });
  if (o.mobile) await s('Emulation.setTouchEmulationEnabled', { enabled: true }).catch(() => undefined);
  if (o.blockLocalNetwork) await s('Fetch.enable', { patterns: [{ urlPattern: '*' }] });

  const evaluate = async <T>(expression: string): Promise<T> => {
    const r = await s('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(describeException(r.exceptionDetails));
    return r.result?.value as T;
  };
  const waitUntil = async (cond: () => boolean, ms: number) => {
    const end = Date.now() + ms;
    while (!cond() && Date.now() < end) await sleep(100);
    return cond();
  };
  /** Until the network is quiet for `quietMs` (at most `maxMs`: some pages keep a connection open). */
  const settle = async (quietMs: number, maxMs: number) => {
    const end = Date.now() + maxMs;
    while (Date.now() < end && (inflight > 0 || Date.now() - lastNetwork < quietMs)) await sleep(100);
  };
  const pageText = () => evaluate<string>('document.body ? document.body.innerText : ""').catch(() => '');
  const waitForText = async (text: string, ms: number): Promise<number | undefined> => {
    const start = Date.now();
    const want = text.toLowerCase();
    while (Date.now() - start < ms) {
      if ((await pageText()).toLowerCase().includes(want)) return Date.now() - start;
      await sleep(250);
    }
    return undefined;
  };
  const navigate = async (url: string): Promise<string | undefined> => {
    loading = true;
    const nav = await s('Page.navigate', { url }, o.timeoutMs + 10_000);
    if (nav.errorText) {
      loading = false;
      return nav.errorText;
    }
    mainFrame = nav.frameId ?? mainFrame;
    mainLoader = nav.loaderId ?? mainLoader;
    if (!(await waitUntil(() => !loading, o.timeoutMs))) notes.push(`The page had not finished loading after ${Math.round(o.timeoutMs / 1000)}s.`);
    await settle(500, 5_000);
    return undefined;
  };

  const notes: string[] = [];
  const startedAt = Date.now();
  const openError = await navigate(o.url);
  const lines: string[] = [];
  if (openError) {
    lines.push(`Could not open ${o.url} in a hidden ${o.browser.name}: ${openError}.`);
    if (/CONNECTION_REFUSED/.test(openError)) lines.push('Nothing accepts connections there: is the server running (read_process), and is the port right?');
    return { report: lines.join('\n') };
  }
  lines.push(
    `Opened ${o.url}${mainStatus ? ` (HTTP ${mainStatus})` : ''} in a hidden ${o.browser.name} ${String(version.product ?? '').replace(/^[^/]*\//, '')}, ${width}×${height}${o.mobile ? ' (phone size)' : ''}, in ${((Date.now() - startedAt) / 1000).toFixed(1)}s.`,
  );
  if (o.waitFor) {
    const took = await waitForText(o.waitFor, o.timeoutMs);
    notes.push(took === undefined ? `"${o.waitFor}" did not appear within ${Math.round(o.timeoutMs / 1000)}s.` : `"${o.waitFor}" appeared after ${(took / 1000).toFixed(1)}s.`);
  }

  // The steps, in order; one that fails ends them (the next ones usually depend on it).
  const done: string[] = [];
  for (let i = 0; i < o.actions.length; i++) {
    const a = o.actions[i];
    let result: string;
    let failedStep = false;
    try {
      result = await runAction(a);
    } catch (e) {
      result = `failed: ${(e as Error).message}`;
      failedStep = true;
    }
    if (/^(not done|failed)/.test(result)) failedStep = true;
    done.push(`${i + 1}. ${a.raw}: ${result}`);
    if (failedStep) {
      if (i + 1 < o.actions.length) done.push(`(The remaining ${o.actions.length - i - 1} step${o.actions.length - i - 1 === 1 ? '' : 's'} were not done.)`);
      break;
    }
  }

  async function runAction(a: PageAction): Promise<string> {
    switch (a.kind) {
      case 'wait':
        await sleep(a.ms);
        return 'waited';
      case 'wait_for': {
        const took = await waitForText(a.text, Math.min(o.timeoutMs, 15_000));
        return took === undefined ? `not done: the text did not appear within ${Math.round(Math.min(o.timeoutMs, 15_000) / 1000)}s` : `appeared after ${(took / 1000).toFixed(1)}s`;
      }
      case 'goto': {
        const current = await evaluate<string>('location.href');
        const next = new URL(a.url, current);
        if (next.origin !== new URL(current).origin) return 'not done: goto only opens pages of the same site (use another check_page call for another site)';
        const err = await navigate(next.href);
        return err ? `failed: ${err}` : `opened ${next.href}${mainStatus ? ` (HTTP ${mainStatus})` : ''}`;
      }
      case 'press': {
        const k = KEYS[a.key.toLowerCase().replace(/\s+/g, '')] ?? (a.key.length === 1 ? { key: a.key, code: '', keyCode: a.key.toUpperCase().charCodeAt(0), text: a.key } : undefined);
        if (!k) return `not done: unknown key (use Enter, Tab, Escape, Backspace, Delete, Space, arrow keys, Home, End, PageUp, PageDown or one character)`;
        await s('Input.dispatchKeyEvent', { type: k.text ? 'keyDown' : 'rawKeyDown', key: k.key, code: k.code, windowsVirtualKeyCode: k.keyCode, text: k.text });
        await s('Input.dispatchKeyEvent', { type: 'keyUp', key: k.key, code: k.code, windowsVirtualKeyCode: k.keyCode });
        await afterInput();
        return `pressed ${k.key === ' ' ? 'Space' : k.key}`;
      }
      case 'click': {
        const r = await evaluate<any>(`(${ACT})('click', ${JSON.stringify(a.target)}, '')`);
        if (r?.error) return `not done: ${r.error}`;
        await s('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y });
        await s('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 });
        await s('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 });
        await afterInput();
        return `clicked ${r.desc}${r.disabled ? ' (it is disabled)' : ''}${r.hidden ? ' (it is not visible)' : ''}`;
      }
      case 'fill': {
        const r = await evaluate<any>(`(${ACT})('fill', ${JSON.stringify(a.target)}, '')`);
        if (r?.error) return `not done: ${r.error}`;
        if (a.text) await s('Input.insertText', { text: a.text });
        await afterInput();
        return `filled ${r.desc}${r.focused ? '' : ' (it did not take the focus)'}`;
      }
      case 'select': {
        const r = await evaluate<any>(`(${ACT})('select', ${JSON.stringify(a.target)}, ${JSON.stringify(a.text)})`);
        if (r?.error) return `not done: ${r.error}`;
        await afterInput();
        return r.desc;
      }
    }
  }

  async function afterInput(): Promise<void> {
    await sleep(150);
    if (loading) await waitUntil(() => !loading, o.timeoutMs);
    await settle(300, 3_000);
  }

  // What the page shows now.
  const info = await evaluate<{ title: string; url: string; text: string }>('({ title: document.title, url: location.href, text: document.body ? document.body.innerText : "" })').catch(
    () => ({ title: '', url: o.url, text: '' }),
  );
  const controls = await evaluate<any[]>(CONTROLS).catch(() => []);
  let screenshot: Buffer | undefined;
  if (o.screenshot) {
    try {
      const shot = await s('Page.captureScreenshot', { format: 'png' });
      screenshot = Buffer.from(String(shot.data), 'base64');
    } catch (e) {
      notes.push(`No screenshot: ${(e as Error).message}`);
    }
  }

  if (info.url && info.url !== o.url) lines.push(`Now at: ${info.url}`);
  if (info.title) lines.push(`Title: ${info.title}`);
  lines.push(...notes);
  if (done.length) lines.push('Steps:', ...done);
  const section = (title: string, list: string[], max: number) => {
    if (!list.length) return;
    lines.push(`${title} (${list.length}):`, ...list.slice(0, max).map((l) => `- ${l}`));
    if (list.length > max) lines.push(`- … and ${list.length - max} more`);
  };
  section('Errors in the page', pageErrors, 10);
  section('Console errors and warnings', consoleLines, 15);
  section('Failed requests', failed, 15);
  section('Blocked requests to your computer or local network', blocked, 5);
  section('Dialogs (accepted)', dialogs, 5);
  if (!pageErrors.length && !consoleLines.length && !failed.length) lines.push(`No errors in the console and no failed requests${logCount ? ` (${logCount} console message${logCount === 1 ? '' : 's'} logged)` : ''}.`);
  if (controls.length) {
    lines.push(`Controls (${controls.length}${controls.length >= 40 ? ', the first 40' : ''}):`);
    for (const c of controls) {
      const state = [c.disabled ? 'disabled' : '', c.checked === true ? 'checked' : c.checked === false ? 'not checked' : '', c.value ? `value "${c.value}"` : ''].filter(Boolean).join(', ');
      lines.push(`- ${c.kind}${c.label ? ` "${c.label}"` : ''}${c.selector && !c.selector.startsWith('text=') ? ` (${c.selector})` : ''}${state ? ` [${state}]` : ''}`);
    }
  }
  const text = info.text.replace(/\n{3,}/g, '\n\n').trim();
  lines.push(text ? `Visible text:\n${clipText(text, o.maxTextChars)}` : 'The page shows no text.');
  return { report: lines.join('\n'), screenshot };
}

function describeException(d: any): string {
  const desc = String(d?.exception?.description ?? d?.text ?? 'error');
  const [first, ...rest] = desc.split('\n');
  const frame = rest.find((l: string) => /^\s*at\s/.test(l));
  const where = d?.url ? ` (${d.url}:${(d.lineNumber ?? 0) + 1})` : frame ? ` (${frame.trim().replace(/^at\s+/, '')})` : '';
  return clip(`${first}${where}`, 400);
}

function clip(s: string, max: number): string {
  const t = String(s ?? '');
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function clipText(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}\n…(${text.length - max} more characters)` : text;
}
