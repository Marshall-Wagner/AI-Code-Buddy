/** The fetch_url tool: downloads a web page (or other text) and turns HTML into readable text. */
import * as dns from 'dns/promises';
import { lookup as dnsLookup } from 'dns';
import * as http from 'http';
import * as https from 'https';
import * as net from 'net';
import type { Readable } from 'stream';
import * as zlib from 'zlib';
import { linkedAbort } from '../api/http';

const MAX_BYTES = 5 * 1024 * 1024;
const TIMEOUT_MS = 20_000;
const MAX_REDIRECTS = 5;

export interface WebPage {
  url: string;
  status: number;
  contentType: string;
  title?: string;
  text: string;
  truncated: boolean;
}

/** True for loopback, private, link-local, carrier-grade NAT and unspecified IPv4/IPv6 addresses. */
export function isPrivateAddress(ip: string): boolean {
  let a = ip.toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  // IPv4-mapped IPv6 (::ffff:127.0.0.1 or ::ffff:7f00:1).
  const mapped = /^::ffff:(.+)$/.exec(a);
  if (mapped) {
    const rest = mapped[1];
    if (net.isIPv4(rest)) a = rest;
    else {
      const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(rest);
      if (hex) {
        const hi = parseInt(hex[1], 16);
        const lo = parseInt(hex[2], 16);
        a = `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
      }
    }
  }
  if (net.isIPv4(a)) {
    const [p, q] = a.split('.').map(Number);
    return (
      p === 0 || p === 10 || p === 127 || (p === 169 && q === 254) || (p === 172 && q >= 16 && q <= 31) || (p === 192 && q === 168) || (p === 100 && q >= 64 && q <= 127)
    );
  }
  if (net.isIPv6(a)) {
    return a === '::' || a === '::1' || /^f[cd]/.test(a) || /^fe[89ab]/.test(a);
  }
  return false;
}

/** True for addresses on this computer or the local network, judged by the name alone (no DNS). */
export function isPrivateHost(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase();
  } catch {
    return false;
  }
  // "localhost." and "router." resolve like "localhost" and "router".
  host = host.replace(/\.$/, '');
  if (net.isIP(host)) return isPrivateAddress(host);
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  // Single-label names and local suffixes resolve on the LAN.
  return !host.includes('.') || /\.(local|lan|home|internal|intranet|corp|localdomain|home\.arpa)$/.test(host);
}

/**
 * True when the address is on this computer or the local network, by its name or by what the name
 * resolves to (catches public names pointing at private addresses, such as 127.0.0.1.nip.io).
 * A server could still answer differently when the page is fetched a moment later (DNS rebinding);
 * this check narrows that window, it cannot close it.
 */
export async function isPrivateTarget(url: string): Promise<boolean> {
  if (isPrivateHost(url)) return true;
  let host: string;
  try {
    host = new URL(url).hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  } catch {
    return false;
  }
  try {
    const addresses = await Promise.race([
      dns.lookup(host, { all: true, verbatim: true }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('DNS timeout')), 5000).unref?.()),
    ]);
    return addresses.some((a) => isPrivateAddress(a.address));
  } catch {
    return false; // the fetch fails the same way
  }
}

export function checkWebUrl(input: unknown): string {
  const raw = typeof input === 'string' ? input.trim() : '';
  if (!raw) throw new Error('The "url" argument is required.');
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error(`"${raw}" is not a valid URL. Use a full address starting with https://`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Only http:// and https:// addresses can be fetched.');
  if (u.username || u.password) throw new Error('URLs with a user name or password are not fetched.');
  return u.toString();
}

/** A redirect: not followed (false), followed to a public address (true), or followed also into this computer or the local network ('private'). */
export type RedirectDecision = boolean | 'private';

export interface FetchOptions {
  /** The first address may be on this computer or the local network (the user approved it as such). */
  allowPrivate?: boolean;
  /** The DNS lookup to use (tests). */
  lookup?: net.LookupFunction;
}

/** Refused at connection time: the name now points into this computer or the local network. */
export class PrivateAddressError extends Error {
  readonly code = 'EPRIVATE';
}

/**
 * Fetches a page. Redirects are followed one at a time and every new address goes through `allowRedirect`
 * (the tool asks the user before following one to a local-network address).
 *
 * The address is checked again when the connection is made, not only before (OWASP A10, SSRF): a name that
 * pointed to a public server when it was checked could point into the local network a moment later (DNS
 * rebinding). A connection to this computer or the local network is only made for an address the user
 * approved as such (`allowPrivate`, or a redirect decided as 'private').
 */
export async function fetchWebPage(
  url: string,
  signal?: AbortSignal,
  allowRedirect?: (next: string) => Promise<RedirectDecision>,
  timeoutMs = TIMEOUT_MS,
  options: FetchOptions = {},
): Promise<WebPage> {
  let current = url;
  let allowPrivate = options.allowPrivate === true;
  // Every request has its own time limit, which does not run while the user decides about a redirect.
  for (let hop = 0; ; hop++) {
    const link = linkedAbort(signal, timeoutMs);
    let location: string | undefined;
    try {
      const res = await get(current, { signal: link.signal, allowPrivate, lookup: options.lookup });
      const status = res.statusCode ?? 0;
      location = status >= 300 && status < 400 ? (res.headers.location ?? undefined) : undefined;
      if (!location) return await readPage(res, current);
      res.destroy();
    } catch (e) {
      if (link.timedOut()) throw new Error(`The page did not load within ${Math.round(timeoutMs / 1000)}s.`);
      throw e;
    } finally {
      link.dispose();
    }
    if (hop >= MAX_REDIRECTS) throw new Error(`Too many redirects (more than ${MAX_REDIRECTS}).`);
    const next = checkWebUrl(new URL(location, current).toString());
    if (allowRedirect) {
      const decision = await allowRedirect(next);
      if (!decision) throw new Error(`The page redirects to ${next}, which was not allowed.`);
      allowPrivate = decision === 'private';
    }
    current = next;
  }
}

/** One GET request, connecting only where it may (see fetchWebPage). */
function get(url: string, o: { signal: AbortSignal; allowPrivate: boolean; lookup?: net.LookupFunction }): Promise<http.IncomingMessage> {
  const u = new URL(url);
  const host = u.hostname.replace(/^\[|\]$/g, '');
  // An address written as numbers is not looked up: checked here.
  if (!o.allowPrivate && net.isIP(host) && isPrivateAddress(host)) {
    return Promise.reject(new PrivateAddressError(`${host} is on this computer or the local network, so it was not opened.`));
  }
  const lookup: net.LookupFunction = (hostname, opts, callback) => {
    (o.lookup ?? (dnsLookup as unknown as net.LookupFunction))(hostname, opts, (err, address, family) => {
      if (err || o.allowPrivate) return callback(err, address, family);
      const list = Array.isArray(address) ? address.map((a) => a.address) : [address];
      const inside = list.find((a) => isPrivateAddress(a));
      if (inside) return callback(new PrivateAddressError(`${hostname} now points to ${inside}, an address on this computer or the local network, so it was not opened.`), address, family);
      callback(null, address, family);
    });
  };
  return new Promise((resolve, reject) => {
    const req = (u.protocol === 'https:' ? https : http).request(
      u,
      {
        method: 'GET',
        signal: o.signal,
        lookup,
        headers: {
          // A generic client name; nothing about the user.
          'User-Agent': 'Mozilla/5.0 (compatible; AICodeBuddy; VS Code extension)',
          Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,application/json;q=0.9,*/*;q=0.5',
          'Accept-Encoding': 'gzip, deflate, br',
        },
      },
      resolve,
    );
    req.on('error', reject);
    req.end();
  });
}

/** Reads and converts the final response (still under its request's time limit). */
async function readPage(res: http.IncomingMessage, finalUrl: string): Promise<WebPage> {
  const status = res.statusCode ?? 0;
  const contentType = String(res.headers['content-type'] ?? '').toLowerCase();
  const textual = !contentType || /^text\/|json|xml|javascript|yaml|toml|csv/.test(contentType);
  if (!textual) {
    res.destroy();
    return { url: finalUrl, status, contentType, text: `(Not shown: the server sent ${contentType}, which is not text.)`, truncated: false };
  }
  const { text: body, truncated } = await readLimited(res, MAX_BYTES);
  const isHtml = /html|xhtml/.test(contentType) || (!contentType && /^\s*<(!doctype html|html)/i.test(body));
  if (!isHtml) return { url: finalUrl, status, contentType, text: body, truncated };
  const page = htmlToText(body, finalUrl);
  return { url: finalUrl, status, contentType, title: page.title, text: page.text, truncated };
}

/** The body, unpacked (gzip, deflate, br), up to `maxBytes` of it: a small download that unpacks to gigabytes stops there. */
async function readLimited(res: http.IncomingMessage, maxBytes: number): Promise<{ text: string; truncated: boolean }> {
  const encoding = String(res.headers['content-encoding'] ?? '').toLowerCase().trim();
  const stream: Readable =
    encoding === 'gzip' || encoding === 'x-gzip'
      ? res.pipe(zlib.createGunzip())
      : encoding === 'deflate'
        ? res.pipe(zlib.createInflate())
        : encoding === 'br'
          ? res.pipe(zlib.createBrotliDecompress())
          : res;
  const chunks: Buffer[] = [];
  let size = 0;
  let truncated = false;
  try {
    for await (const chunk of stream) {
      chunks.push(chunk as Buffer);
      size += (chunk as Buffer).length;
      if (size >= maxBytes) {
        truncated = true;
        break;
      }
    }
  } catch (e) {
    if (stream !== res && !res.destroyed) throw new Error(`The page could not be unpacked (${encoding}): ${(e as Error).message}`);
    throw e;
  } finally {
    res.destroy();
    if (stream !== res) stream.destroy();
  }
  return { text: new TextDecoder('utf-8').decode(Buffer.concat(chunks).subarray(0, maxBytes)), truncated };
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', copy: '©',
  reg: '®', trade: '™', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', bull: '•',
  middot: '·', times: '×', rarr: '→', larr: '←', deg: '°', euro: '€', pound: '£', yen: '¥', shy: '',
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return NAMED_ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** Readable text from HTML: headings, paragraphs, lists, links and code blocks; scripts, styles and markup removed. */
export function htmlToText(html: string, baseUrl?: string): { title?: string; text: string } {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = titleMatch ? decodeEntities(titleMatch[1].replace(/\s+/g, ' ').trim()) || undefined : undefined;
  let s = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<head[\s\S]*?<\/head>/gi, '')
    .replace(/<(script|style|noscript|svg|template|iframe|canvas|select)\b[\s\S]*?<\/\1>/gi, '');

  // Keep code blocks as they are.
  const blocks: string[] = [];
  s = s.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_m, inner: string) => {
    blocks.push(decodeEntities(inner.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')).replace(/\n+$/, ''));
    return `\u0000${blocks.length - 1}\u0000`;
  });

  s = s.replace(/\s+/g, ' ');
  s = s.replace(/<a\b[^>]*?href\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi, (_m, _q, d, sq, bare, inner: string) => {
    const text = inner.replace(/<[^>]+>/g, '').trim();
    const href = decodeEntities((d ?? sq ?? bare ?? '').trim());
    if (!text) return '';
    if (!href || /^(#|javascript:|mailto:)/i.test(href)) return text;
    let abs = href;
    try {
      abs = new URL(href, baseUrl).toString();
    } catch {
      // keep as written
    }
    return abs === text ? text : `[${text}](${abs})`;
  });
  s = s
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, level: string, inner: string) => `\n\n${'#'.repeat(Number(level))} ${inner.trim()}\n\n`)
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?(p|div|section|article|main|header|footer|nav|aside|ul|ol|dl|dt|dd|table|thead|tbody|tr|blockquote|figure|figcaption|form|fieldset|details|summary|hr)\b[^>]*>/gi, '\n')
    .replace(/<\/t[dh]>\s*<t[dh]\b[^>]*>/gi, ' | ')
    .replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, '`$1`')
    .replace(/<[^>]+>/g, '');
  s = decodeEntities(s)
    .replace(/\u0000(\d+)\u0000/g, '\n\n\u0000$1\u0000\n\n')
    .split('\n')
    .map((l) => l.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  // Code blocks go back in last, so their indentation survives the clean-up above.
  const text = s.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => `\`\`\`\n${blocks[Number(i)]}\n\`\`\``);
  return { title, text };
}
