import * as fs from 'fs/promises';
import * as path from 'path';

/**
 * The file or folder typed after a slash command (/code-review, /explain, /fix). People type paths in many
 * ways: relative to the workspace or absolute, with or without quotes (folder names often contain spaces),
 * as an @-mention, with words after it ("/code-review server security"), or just the name of a folder that
 * sits deeper in the project ("src" for server/src).
 */

export interface FoundPath {
  abs: string;
  isFile: boolean;
}

/** Quotes, a leading @ and spaces around the text removed. */
export function cleanPath(s: string): string {
  return s
    .trim()
    .replace(/^@/, '')
    .replace(/^["'`]+|["'`]+$/g, '')
    .trim();
}

async function statPath(abs: string): Promise<FoundPath | undefined> {
  try {
    const st = await fs.stat(abs);
    return { abs, isFile: st.isFile() };
  } catch {
    return undefined;
  }
}

/** An existing file or folder: absolute, or relative to one of the workspace folders. */
export async function resolveExisting(input: string, roots: string[]): Promise<FoundPath | undefined> {
  const cleaned = cleanPath(input);
  if (!cleaned) return undefined;
  if (path.isAbsolute(cleaned)) return statPath(cleaned);
  for (const root of roots) {
    const found = await statPath(path.resolve(root, cleaned));
    if (found) return found;
  }
  return undefined;
}

/** Where each word of the text ends; a quoted part counts as one word. */
function wordEnds(text: string): number[] {
  const ends: number[] = [];
  const re = /"[^"]*"?|'[^']*'?|\S+/g;
  for (let m = re.exec(text); m; m = re.exec(text)) ends.push(m.index + m[0].length);
  return ends;
}

/** The first word of the text (a quoted part counts as one). */
export function firstWord(text: string): string {
  return /^\s*("[^"]*"?|'[^']*'?|\S+)/.exec(text)?.[1] ?? '';
}

/**
 * The longest start of the text that is an existing path, and the rest (for example a focus for the review).
 * Paths with spaces work without quotes.
 */
export async function splitLeadingPath(text: string, roots: string[]): Promise<{ target?: FoundPath; rest: string }> {
  const ends = wordEnds(text);
  for (let k = ends.length; k >= 1; k--) {
    const target = await resolveExisting(text.slice(0, ends[k - 1]), roots);
    if (target) return { target, rest: text.slice(ends[k - 1]).trim() };
  }
  return { rest: text.trim() };
}

function normalize(p: string, platform: NodeJS.Platform): string {
  const s = p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  return platform === 'win32' ? s.toLowerCase() : s;
}

/**
 * Files and folders whose path ends with `name` ("src", "server/src", "Main.kt"): for a name typed without
 * the folders above it. Nearest matches first. Dependency and build folders are not searched; the search
 * stops after `limit` matches or `maxEntries` entries.
 */
export async function findByName(
  roots: string[],
  name: string,
  ignored: Set<string>,
  opts: { limit?: number; maxEntries?: number; platform?: NodeJS.Platform } = {},
): Promise<string[]> {
  const platform = opts.platform ?? process.platform;
  const want = normalize(cleanPath(name), platform);
  if (!want || want.split('/').includes('..') || path.isAbsolute(want)) return [];
  const limit = opts.limit ?? 10;
  const maxEntries = opts.maxEntries ?? 50_000;
  const found: string[] = [];
  let seen = 0;
  for (const root of roots) {
    const queue = [''];
    while (queue.length && found.length < limit && seen < maxEntries) {
      const rel = queue.shift()!;
      let entries: import('fs').Dirent[];
      try {
        entries = await fs.readdir(path.join(root, rel), { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries) {
        seen++;
        const childRel = rel ? `${rel}/${e.name}` : e.name;
        const key = normalize(childRel, platform);
        if ((key === want || key.endsWith(`/${want}`)) && found.length < limit) found.push(path.join(root, childRel));
        if (e.isDirectory() && !ignored.has(e.name) && !e.name.startsWith('.')) queue.push(childRel);
      }
    }
  }
  return found;
}
