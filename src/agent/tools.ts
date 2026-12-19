import * as vscode from 'vscode';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { ChildProcess, spawn } from 'child_process';
import { ApprovalKind } from '../protocol';
import { OUTLINE_MARK } from '../context/pruner';
import { ToolDefinition } from '../types';
import { resolveShell } from './shell';
import { checkWebUrl, fetchWebPage, isPrivateHost, isPrivateTarget } from './webFetch';

export interface ApprovalRequest {
  kind: ApprovalKind;
  /** Short description shown on the approval card. */
  note: string;
  outsideWorkspace?: boolean;
  /** Always ask, even when auto-approve is on (e.g. commands that change the persistent PATH). */
  force?: boolean;
  /** Approve without asking whatever the auto-approve switch for this kind says (e.g. git push set to "Auto-approve"). */
  autoApprove?: boolean;
  /** Warning shown on the approval card. */
  warning?: string;
  diff?: { target: vscode.Uri; original: string; proposed: string; title: string };
}

export interface ApprovalResult {
  approved: boolean;
  feedback?: string;
}

export interface ToolContext {
  /** Workspace root folder (fsPath). */
  root?: string;
  signal: AbortSignal;
  /** Upper bound for tool output, derived from the model's context window. */
  maxOutputChars: number;
  /** read_file returns an outline instead of the content for files larger than this (no line range given). */
  autoOutlineChars?: number;
  commandTimeoutSeconds: number;
  commandShell: string;
  requestApproval(req: ApprovalRequest): Promise<ApprovalResult>;
  onOutput?(chunk: string): void;
}

export interface ToolOutcome {
  output: string;
  rejected?: boolean;
  feedback?: string;
  /** Complete output when `output` had to be shortened (kept for read_output). */
  fullOutput?: string;
}

function tool(name: string, description: string, properties: Record<string, unknown>, required: string[]): ToolDefinition {
  return { type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } };
}

const pathParam = { type: 'string', description: 'Path relative to the workspace root (absolute paths are also accepted).' };

export const TOOL_DEFINITIONS: ToolDefinition[] = [
  tool(
    'read_file',
    'Read a text file. Large files return an outline (functions, classes with line numbers) plus the first lines; then read the parts you need with start_line/end_line.',
    {
      path: pathParam,
      start_line: { type: 'integer', description: 'First line to read (1-based). Optional.' },
      end_line: { type: 'integer', description: 'Last line to read (inclusive). Optional.' },
      outline: { type: 'boolean', description: 'Return only the outline of the file.' },
    },
    ['path'],
  ),
  tool(
    'find_symbol',
    'Find where functions, classes, methods, types or variables are defined in the workspace, by name. Cheaper than reading whole files.',
    { query: { type: 'string', description: 'The symbol name (or part of it).' } },
    ['query'],
  ),
  tool(
    'list_files',
    'List files and folders in a directory. Folder names end with "/".',
    {
      path: { type: 'string', description: 'Directory relative to the workspace root. Defaults to the root.' },
      recursive: { type: 'boolean', description: 'Include subfolders (skips node_modules, .git and build output).' },
    },
    [],
  ),
  tool(
    'search_files',
    'Search file contents in the workspace with a regular expression (JavaScript syntax, case-sensitive). Returns path:line: text for each match.',
    {
      regex: { type: 'string', description: 'Regular expression to search for.' },
      path: { type: 'string', description: 'Folder to search in, relative to the workspace root. Defaults to the root.' },
      file_pattern: { type: 'string', description: 'Optional glob to filter files, e.g. "*.ts" or "src/**/*.py".' },
    },
    ['regex'],
  ),
  tool(
    'write_file',
    'Create a file or replace an entire file with new content. Parent folders are created automatically.',
    { path: pathParam, content: { type: 'string', description: 'The complete content of the file.' } },
    ['path', 'content'],
  ),
  tool(
    'replace_in_file',
    'Edit a file by replacing an exact piece of existing text. old_text must match the file exactly (including whitespace and indentation) and be unique in the file, unless replace_all is true.',
    {
      path: pathParam,
      old_text: { type: 'string', description: 'Exact existing text to replace. Include a few surrounding lines to make it unique.' },
      new_text: { type: 'string', description: 'Replacement text.' },
      replace_all: { type: 'boolean', description: 'Replace every occurrence instead of exactly one.' },
    },
    ['path', 'old_text', 'new_text'],
  ),
  tool(
    'run_command',
    'Run a shell command and return its combined output and exit code. The command must not wait for interactive input.',
    {
      command: { type: 'string', description: 'The command line to run.' },
      cwd: { type: 'string', description: 'Working directory relative to the workspace root. Optional.' },
    },
    ['command'],
  ),
  tool(
    'fetch_url',
    'Fetch a web page or other text resource over http(s) and return it as text (HTML becomes plain text with links). Use it for documentation, issues or references the user points to.',
    { url: { type: 'string', description: 'The full address, starting with https:// or http://.' } },
    ['url'],
  ),
  tool(
    'read_output',
    'Show more of a long tool output that was shortened or hidden (the note gives its id). Use start_line/end_line for a range or regex to search it.',
    {
      id: { type: 'integer', description: 'The output id.' },
      start_line: { type: 'integer', description: 'First line (1-based). Optional.' },
      end_line: { type: 'integer', description: 'Last line (inclusive). Optional.' },
      regex: { type: 'string', description: 'Only lines matching this regular expression. Optional.' },
    },
    ['id'],
  ),
  tool(
    'recall',
    'Search older messages of this task that were compacted away (earlier file contents, command output, decisions) by keywords.',
    { query: { type: 'string', description: 'Keywords: names, file paths, error messages.' } },
    ['query'],
  ),
  tool(
    'update_task_notes',
    'Save short notes about the task: goal, plan steps and their status, key facts, files changed. They are kept when old messages are compacted. Replace the whole note each time; keep it under 250 words.',
    { notes: { type: 'string', description: 'The complete notes.' } },
    ['notes'],
  ),
];

/** Offered only when skills are installed (see projectContext). */
export const LOAD_SKILL_TOOL: ToolDefinition = tool(
  'load_skill',
  'Load a skill (instructions for a specific kind of task) listed under "Skills" in the system prompt. Use it when a skill fits the task, before starting.',
  {
    name: { type: 'string', description: 'The skill name.' },
    file: { type: 'string', description: 'Another file of the skill to open (as listed when the skill was loaded). Optional.' },
  },
  ['name'],
);

/** Tools answered by the agent itself (from its stores), not by executeTool. */
export const AGENT_TOOLS = new Set(['read_output', 'recall', 'update_task_notes', 'load_skill']);

/** Shorter tool descriptions for small context windows (every token counts on every request). */
export function compactToolDefinitions(defs: ToolDefinition[]): ToolDefinition[] {
  const firstSentence = (s: string) => (/^[^.]*\./.exec(s)?.[0] ?? s).trim();
  return defs.map((d) => {
    const params = d.function.parameters as { type: string; properties: Record<string, { type: string; description?: string }>; required: string[] };
    const properties: Record<string, { type: string; description?: string }> = {};
    for (const [k, v] of Object.entries(params.properties)) {
      properties[k] = { type: v.type, ...(v.description ? { description: firstSentence(v.description).replace(/\s*\(.*?\)/g, '') } : {}) };
    }
    return { type: 'function', function: { name: d.function.name, description: firstSentence(d.function.description), parameters: { ...params, properties } } };
  });
}

const TOOL_NAMES = new Set(TOOL_DEFINITIONS.map((t) => t.function.name));

/** Tools that cannot change the workspace: the only ones offered in Plan mode. */
export const READ_ONLY_TOOLS = new Set([
  'read_file', 'list_files', 'search_files', 'find_symbol', 'fetch_url', 'read_output', 'recall', 'update_task_notes', 'load_skill',
]);

export function toolsForMode(
  mode: 'plan' | 'act' | 'chat',
  options: { compact?: boolean; skills?: boolean } = {},
): ToolDefinition[] | undefined {
  if (mode === 'chat') return undefined;
  const base = options.skills ? [...TOOL_DEFINITIONS, LOAD_SKILL_TOOL] : TOOL_DEFINITIONS;
  const defs = mode === 'plan' ? base.filter((t) => READ_ONLY_TOOLS.has(t.function.name)) : base;
  return options.compact ? compactToolDefinitions(defs) : defs;
}
const IGNORED_DIRS = new Set([
  'node_modules', '.git', '.hg', '.svn', 'dist', 'out', 'build', '.next', '.nuxt', 'coverage',
  '__pycache__', '.venv', 'venv', 'env', 'target', '.gradle', '.idea', '.vscode-test', '.cache', 'bin', 'obj',
]);
const SEARCH_EXCLUDE = '**/{node_modules,.git,dist,out,build,.next,coverage,__pycache__,.venv,venv,target,bin,obj}/**';

export async function executeTool(name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
  if (!TOOL_NAMES.has(name)) {
    throw new Error(`Unknown tool "${name}". Available tools: ${[...TOOL_NAMES].join(', ')}.`);
  }
  switch (name) {
    case 'read_file':
      return readFileTool(args, ctx);
    case 'list_files':
      return listFilesTool(args, ctx);
    case 'search_files':
      return searchFilesTool(args, ctx);
    case 'write_file':
      return writeFileTool(args, ctx);
    case 'replace_in_file':
      return replaceInFileTool(args, ctx);
    case 'run_command':
      return runCommandTool(args, ctx);
    case 'find_symbol':
      return findSymbolTool(args, ctx);
    case 'fetch_url':
      return fetchUrlTool(args, ctx);
    default:
      throw new Error(`Unknown tool "${name}".`);
  }
}

/** One-line description of a tool call for the chat UI. */
export function summarizeToolArgs(name: string, args: Record<string, unknown>): string {
  const s = (v: unknown) => (typeof v === 'string' ? v : '');
  switch (name) {
    case 'read_file': {
      const range = args.start_line || args.end_line ? ` (lines ${args.start_line ?? 1}-${args.end_line ?? 'end'})` : '';
      return `${s(args.path)}${range}`;
    }
    case 'list_files':
      return `${s(args.path) || '.'}${args.recursive ? ' (recursive)' : ''}`;
    case 'search_files':
      return `/${s(args.regex)}/ in ${s(args.path) || '.'}${args.file_pattern ? ` (${s(args.file_pattern)})` : ''}`;
    case 'write_file':
    case 'replace_in_file':
      return s(args.path);
    case 'run_command':
      return s(args.command);
    case 'fetch_url':
      return s(args.url);
    case 'find_symbol':
    case 'recall':
      return s(args.query);
    case 'read_output': {
      const range = args.start_line || args.end_line ? ` lines ${args.start_line ?? 1}-${args.end_line ?? 'end'}` : '';
      return `#${String(args.id ?? '?')}${range}${args.regex ? ` /${s(args.regex)}/` : ''}`;
    }
    case 'update_task_notes':
      return `${s(args.notes).split(/\s+/).filter(Boolean).length} words`;
    default:
      return '';
  }
}

// ---------------------------------------------------------------------------------------------
// Paths and file access

interface Target {
  abs: string;
  rel: string;
  inside: boolean;
}

function resolveTarget(ctx: ToolContext, input: unknown, defaultToRoot = false): Target {
  let p = typeof input === 'string' ? input.trim() : '';
  if (!p) {
    if (!defaultToRoot) throw new Error('The "path" argument is required.');
    p = '.';
  }
  p = p.replace(/^["'`]+|["'`]+$/g, '');
  if (/^file:\/\//i.test(p)) p = vscode.Uri.parse(p).fsPath;
  // "/src/app.ts" on Windows almost always means workspace-relative.
  if (process.platform === 'win32' && /^[\\/](?![\\/])/.test(p) && ctx.root) p = p.slice(1);

  let abs: string;
  if (path.isAbsolute(p)) {
    abs = path.normalize(p);
  } else {
    if (!ctx.root) throw new Error('No workspace folder is open, so relative paths cannot be resolved. Use an absolute path.');
    abs = path.resolve(ctx.root, p);
  }
  const inside = !!ctx.root && isInside(ctx.root, abs);
  const rel = inside ? (path.relative(ctx.root!, abs) || '.').split(path.sep).join('/') : abs;
  return { abs, rel, inside };
}

function isInside(root: string, abs: string): boolean {
  const r = path.relative(root, abs);
  return r === '' || (!r.startsWith('..') && !path.isAbsolute(r));
}

function samePath(a: string, b: string): boolean {
  const na = path.normalize(a);
  const nb = path.normalize(b);
  return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

function openDocument(abs: string): vscode.TextDocument | undefined {
  return vscode.workspace.textDocuments.find((d) => d.uri.scheme === 'file' && samePath(d.uri.fsPath, abs));
}

function isNotFound(e: unknown): boolean {
  return (e as { code?: string })?.code === 'ENOENT';
}

/** Reads a text file, preferring the editor's (possibly unsaved) content. */
async function readText(abs: string): Promise<string> {
  const doc = openDocument(abs);
  if (doc) return doc.getText();
  const st = await fs.stat(abs);
  if (st.isDirectory()) throw new Error(`${abs} is a directory. Use list_files instead.`);
  if (st.size > 20 * 1024 * 1024) throw new Error(`The file is too large to read (${(st.size / 1024 / 1024).toFixed(1)} MB).`);
  const buf = await fs.readFile(abs);
  if (buf.subarray(0, 8000).includes(0)) throw new Error('The file appears to be binary.');
  const text = buf.toString('utf8');
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

async function writeText(abs: string, content: string): Promise<void> {
  const doc = openDocument(abs);
  if (doc) {
    const edit = new vscode.WorkspaceEdit();
    edit.replace(doc.uri, new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), content);
    if (!(await vscode.workspace.applyEdit(edit))) throw new Error('VS Code refused to apply the edit.');
    await doc.save();
    return;
  }
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, content, 'utf8');
}

function rejected(kind: ApprovalKind, a: ApprovalResult): ToolOutcome {
  const what =
    kind === 'command' ? 'run this command' : kind === 'write' ? 'apply this file change' : kind === 'web' ? 'fetch this web page' : 'allow this read';
  return {
    rejected: true,
    feedback: a.feedback,
    output: `The user declined to ${what}.${a.feedback ? ` User feedback: ${a.feedback}` : ' Ask the user how they want to proceed.'}`,
  };
}

function withFeedback(o: ToolOutcome, a: ApprovalResult): ToolOutcome {
  return a.feedback ? { ...o, output: `${o.output}\n\nUser feedback: ${a.feedback}`, feedback: a.feedback } : o;
}

function intArg(v: unknown): number | undefined {
  const n = typeof v === 'string' ? parseInt(v, 10) : typeof v === 'number' ? Math.floor(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
}

function countLines(s: string): number {
  return s ? s.split(/\r?\n/).length : 0;
}

// ---------------------------------------------------------------------------------------------
// Tools

async function readFileTool(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
  const t = resolveTarget(ctx, args.path);
  const approval = await ctx.requestApproval({
    kind: 'read',
    note: t.inside ? `Read ${t.rel}` : `Read a file outside the workspace: ${t.abs}`,
    outsideWorkspace: !t.inside,
  });
  if (!approval.approved) return rejected('read', approval);

  let text: string;
  try {
    text = await readText(t.abs);
  } catch (e) {
    if (isNotFound(e)) throw new Error(`File not found: ${t.rel}`);
    throw e;
  }
  const lines = text.split(/\r?\n/);
  const total = lines.length;

  // Outline instead of content: on request, or automatically for large files read without a range.
  const wantsOutline = args.outline === true || args.outline === 'true';
  const ranged = args.start_line !== undefined || args.end_line !== undefined;
  const autoLimit = ctx.autoOutlineChars ?? ctx.maxOutputChars;
  const outlined =
    wantsOutline || (!ranged && text.length > autoLimit && total > 80)
      ? await fileOutline(vscode.Uri.file(t.abs), text, Math.floor(ctx.maxOutputChars * 0.6))
      : undefined;
  if (wantsOutline) {
    return withFeedback({ output: `${t.rel} (${total} lines) ${OUTLINE_MARK}\n${outlined!.text}` }, approval);
  }
  // Automatic outline only for structured files (otherwise the classic truncated read is more useful).
  if (outlined && outlined.count >= 3) {
    const outline = outlined.text;
    const headLines: string[] = [];
    let size = outline.length;
    for (let i = 0; i < Math.min(total, 40); i++) {
      const line = `${i + 1}| ${lines[i]}`;
      if (size + line.length > autoLimit) break;
      headLines.push(line);
      size += line.length + 1;
    }
    return withFeedback(
      {
        output:
          `${t.rel} (${total} lines, ~${Math.round(text.length / 3.5)} tokens) ${OUTLINE_MARK}\n` +
          `The file is large, so only its outline and first lines are shown. Read the parts you need with start_line/end_line.\n\n` +
          `Outline:\n${outline}\n\nFirst lines:\n${headLines.join('\n')}`,
      },
      approval,
    );
  }

  const start = Math.min(Math.max(intArg(args.start_line) ?? 1, 1), total);
  const end = Math.min(Math.max(intArg(args.end_line) ?? total, start), total);

  let out = '';
  let last = start - 1;
  for (let i = start; i <= end; i++) {
    const line = `${lines[i - 1]}\n`;
    if (out.length + line.length > ctx.maxOutputChars && i > start) break;
    out += line;
    last = i;
  }
  if (out.length > ctx.maxOutputChars) out = `${out.slice(0, ctx.maxOutputChars)}…[line truncated]\n`;
  const header = start === 1 && last === total ? `${t.rel} (${total} lines)` : `${t.rel} (lines ${start}-${last} of ${total})`;
  const footer =
    last < end
      ? `\n[Truncated at line ${last} to fit the context window. Call read_file with start_line=${last + 1} to continue.]`
      : '';
  return withFeedback({ output: `${header}\n${out}${footer}` }, approval);
}

const SYMBOL_KINDS = [
  'file', 'module', 'namespace', 'package', 'class', 'method', 'property', 'field', 'constructor', 'enum', 'interface',
  'function', 'variable', 'constant', 'string', 'number', 'boolean', 'array', 'object', 'key', 'null', 'enum member',
  'struct', 'event', 'operator', 'type parameter',
];
const MINOR_KINDS = new Set([14, 15, 16, 17, 18, 19, 20, 25]);

interface SymbolLike {
  name: string;
  kind: number;
  containerName?: string;
  range?: vscode.Range;
  location?: { uri: vscode.Uri; range: vscode.Range };
  children?: SymbolLike[];
}

/** Functions, classes, etc. with line ranges: from the language extension if available, else by pattern. */
async function fileOutline(uri: vscode.Uri, text: string, maxChars: number): Promise<{ text: string; count: number }> {
  try {
    const symbols = await vscode.commands.executeCommand<SymbolLike[]>('vscode.executeDocumentSymbolProvider', uri);
    if (Array.isArray(symbols) && symbols.length) {
      const out: string[] = [];
      const walk = (list: SymbolLike[], depth: number) => {
        for (const s of list) {
          if (MINOR_KINDS.has(s.kind) || (depth > 0 && s.kind === 12)) continue;
          const range = s.range ?? s.location?.range;
          const lines = range ? ` L${range.start.line + 1}-${range.end.line + 1}` : '';
          out.push(`${'  '.repeat(depth)}${SYMBOL_KINDS[s.kind] ?? 'symbol'} ${s.name}${lines}`);
          if (s.children?.length && depth < 2) walk(s.children, depth + 1);
        }
      };
      walk(symbols, 0);
      if (out.length) return { text: clipLines(out, maxChars), count: out.length };
    }
  } catch {
    // no symbol provider: fall back to patterns
  }
  const lines = regexOutlineLines(text);
  return { text: lines.length ? clipLines(lines, maxChars) : '(no functions or classes recognized)', count: lines.length };
}

const DEFINITION =
  /^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:pub(?:\(\w+\))?\s+)?(?:(?:public|private|protected|internal|static|override|virtual|final|sealed|partial)\s+)*(?:function\*?|class|interface|type|enum|struct|trait|impl|fn|func|def|module|namespace|record)\s+[\w$<>.,: ]+/;
const ARROW = /^\s*(?:export\s+)?(?:const|let)\s+[\w$]+\s*=\s*(?:async\s+)?(?:\([^)]*\)|[\w$]+)\s*=>/;
const METHOD = /^\s{2,}(?:(?:public|private|protected|static|async|override|get|set)\s+)*[\w$]+\s*\([^)]*\)\s*(?::\s*[^{=]+)?\{\s*$/;

/** Language-agnostic outline: lines that look like definitions, with their line numbers. */
export function regexOutlineLines(text: string): string[] {
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.length < 400 && (DEFINITION.test(l) || ARROW.test(l) || METHOD.test(l))) {
      const trimmed = l.trim().replace(/\s*\{\s*$/, '');
      out.push(`L${i + 1}: ${trimmed.length > 120 ? `${trimmed.slice(0, 120)}…` : trimmed}`);
    }
  }
  return out;
}

function clipLines(lines: string[], maxChars: number): string {
  let size = 0;
  const out: string[] = [];
  for (const l of lines) {
    if (size + l.length + 1 > maxChars) {
      out.push(`… (${lines.length - out.length} more)`);
      break;
    }
    out.push(l);
    size += l.length + 1;
  }
  return out.join('\n');
}

async function findSymbolTool(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  if (!query) throw new Error('The "query" argument is required.');
  const approval = await ctx.requestApproval({ kind: 'read', note: `Find symbol "${query}"` });
  if (!approval.approved) return rejected('read', approval);
  let symbols: SymbolLike[] | undefined;
  try {
    symbols = await vscode.commands.executeCommand<SymbolLike[]>('vscode.executeWorkspaceSymbolProvider', query);
  } catch {
    symbols = undefined;
  }
  if (!symbols?.length) {
    return withFeedback(
      { output: `No symbols named "${query}" found. Symbol search needs a language extension for the file type; use search_files instead.` },
      approval,
    );
  }
  const q = query.toLowerCase();
  const rank = (s: SymbolLike) => (s.name.toLowerCase() === q ? 0 : s.name.toLowerCase().startsWith(q) ? 1 : 2);
  const lines = symbols
    .filter((s) => s.location)
    .sort((a, b) => rank(a) - rank(b))
    .slice(0, 40)
    .map((s) => {
      const file = s.location!.uri.fsPath;
      const rel = ctx.root && isInside(ctx.root, file) ? path.relative(ctx.root, file).split(path.sep).join('/') : file;
      return `${SYMBOL_KINDS[s.kind] ?? 'symbol'} ${s.name}${s.containerName ? ` (in ${s.containerName})` : ''}: ${rel}:${s.location!.range.start.line + 1}`;
    });
  return withFeedback({ output: `${lines.length} match${lines.length === 1 ? '' : 'es'} for "${query}":\n${lines.join('\n')}` }, approval);
}

async function listFilesTool(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
  const t = resolveTarget(ctx, args.path, true);
  const recursive = args.recursive === true || args.recursive === 'true';
  const approval = await ctx.requestApproval({
    kind: 'read',
    note: t.inside ? `List ${t.rel}${recursive ? ' (recursive)' : ''}` : `List a folder outside the workspace: ${t.abs}`,
    outsideWorkspace: !t.inside,
  });
  if (!approval.approved) return rejected('read', approval);

  const limit = 500;
  const entries: string[] = [];
  let truncated = false;
  const walk = async (dir: string, prefix: string, depth: number): Promise<void> => {
    let dirents;
    try {
      dirents = await fs.readdir(dir, { withFileTypes: true });
    } catch (e) {
      if (depth === 0) {
        if (isNotFound(e)) throw new Error(`Folder not found: ${t.rel}`);
        throw e;
      }
      return;
    }
    dirents.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
    for (const d of dirents) {
      if (entries.length >= limit) {
        truncated = true;
        return;
      }
      if (ctx.signal.aborted) return;
      const isDir = d.isDirectory();
      entries.push(`${prefix}${d.name}${isDir ? '/' : ''}`);
      if (recursive && isDir && depth < 12 && !IGNORED_DIRS.has(d.name)) {
        await walk(path.join(dir, d.name), `${prefix}${d.name}/`, depth + 1);
      }
    }
  };
  await walk(t.abs, '', 0);

  let body = entries.length ? entries.join('\n') : '(empty)';
  if (body.length > ctx.maxOutputChars) {
    body = body.slice(0, ctx.maxOutputChars);
    truncated = true;
  }
  const note = truncated ? '\n[Listing truncated. List a subfolder for more.]' : '';
  return withFeedback({ output: `Contents of ${t.rel}${recursive ? ' (recursive)' : ''}:\n${body}${note}` }, approval);
}

async function searchFilesTool(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
  const source = typeof args.regex === 'string' ? args.regex : '';
  if (!source) throw new Error('The "regex" argument is required.');
  let re: RegExp;
  try {
    re = new RegExp(source);
  } catch (e) {
    throw new Error(`Invalid regular expression: ${(e as Error).message}`);
  }
  const t = resolveTarget(ctx, args.path, true);
  if (!t.inside) throw new Error('search_files can only search inside the workspace.');
  const approval = await ctx.requestApproval({ kind: 'read', note: `Search /${source}/ in ${t.rel}` });
  if (!approval.approved) return rejected('read', approval);

  let pattern = typeof args.file_pattern === 'string' && args.file_pattern.trim() ? args.file_pattern.trim() : '**/*';
  if (!pattern.includes('/')) pattern = `**/${pattern}`;
  const files = await vscode.workspace.findFiles(new vscode.RelativePattern(vscode.Uri.file(t.abs), pattern), SEARCH_EXCLUDE, 5000);
  files.sort((a, b) => a.fsPath.localeCompare(b.fsPath));

  const maxMatches = 250;
  const results: string[] = [];
  const matchedFiles = new Set<string>();
  let size = 0;
  let truncated = false;
  outer: for (const file of files) {
    if (ctx.signal.aborted) break;
    let text: string;
    try {
      const st = await fs.stat(file.fsPath);
      if (st.size > 1024 * 1024) continue;
      text = await readText(file.fsPath);
    } catch {
      continue;
    }
    const rel = path.relative(ctx.root!, file.fsPath).split(path.sep).join('/');
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (!re.test(lines[i])) continue;
      const line = lines[i].trim();
      const entry = `${rel}:${i + 1}: ${line.length > 300 ? `${line.slice(0, 300)}…` : line}`;
      if (results.length >= maxMatches || size + entry.length > ctx.maxOutputChars) {
        truncated = true;
        break outer;
      }
      results.push(entry);
      matchedFiles.add(rel);
      size += entry.length + 1;
    }
  }
  if (!results.length) return withFeedback({ output: `No matches for /${source}/ in ${t.rel} (${files.length} files searched).` }, approval);
  const head = `Found ${results.length}${truncated ? '+' : ''} matches in ${matchedFiles.size} files:`;
  const tail = truncated ? '\n[Results truncated. Narrow the search with path or file_pattern.]' : '';
  return withFeedback({ output: `${head}\n${results.join('\n')}${tail}` }, approval);
}

async function writeFileTool(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
  const t = resolveTarget(ctx, args.path);
  if (typeof args.content !== 'string') throw new Error('The "content" argument is required.');
  let original = '';
  let exists = false;
  try {
    original = await readText(t.abs);
    exists = true;
  } catch (e) {
    if (!isNotFound(e)) throw e;
  }
  let content = args.content;
  if (exists && original.includes('\r\n') && !content.includes('\r\n')) content = content.replace(/\n/g, '\r\n');
  if (exists && original === content) return { output: `No changes: ${t.rel} already has this content.` };

  const approval = await ctx.requestApproval({
    kind: 'write',
    note: `${exists ? 'Overwrite' : 'Create'} ${t.rel}`,
    outsideWorkspace: !t.inside,
    diff: {
      target: vscode.Uri.file(t.abs),
      original,
      proposed: content,
      title: `${path.basename(t.abs)}: ${exists ? 'proposed changes' : 'new file'} (Local AI Agent)`,
    },
  });
  if (!approval.approved) return rejected('write', approval);
  await writeText(t.abs, content);
  return withFeedback({ output: `${exists ? 'Updated' : 'Created'} ${t.rel} (${countLines(content)} lines).` }, approval);
}

async function replaceInFileTool(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
  const t = resolveTarget(ctx, args.path);
  if (typeof args.old_text !== 'string' || !args.old_text) throw new Error('The "old_text" argument is required.');
  if (typeof args.new_text !== 'string') throw new Error('The "new_text" argument is required.');
  const replaceAll = args.replace_all === true || args.replace_all === 'true';

  let original: string;
  try {
    original = await readText(t.abs);
  } catch (e) {
    if (isNotFound(e)) throw new Error(`File not found: ${t.rel}. Use write_file to create it.`);
    throw e;
  }
  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  const text = original.replace(/\r\n/g, '\n');
  const oldText = args.old_text.replace(/\r\n/g, '\n');
  const newText = args.new_text.replace(/\r\n/g, '\n');

  const count = text.split(oldText).length - 1;
  let updated: string;
  let replaced: number;
  if (count === 0) {
    const fuzzy = findIgnoringTrailingWhitespace(text, oldText);
    if (!fuzzy) {
      throw new Error(
        `old_text was not found in ${t.rel}. It must match the file exactly, including indentation and whitespace. Read the file again and copy the exact text.`,
      );
    }
    updated = text.slice(0, fuzzy.start) + newText + text.slice(fuzzy.end);
    replaced = 1;
  } else if (count > 1 && !replaceAll) {
    throw new Error(
      `old_text matches ${count} places in ${t.rel}. Include more surrounding lines so it is unique, or set replace_all to true.`,
    );
  } else {
    updated = replaceAll ? text.split(oldText).join(newText) : text.replace(oldText, () => newText);
    replaced = replaceAll ? count : 1;
  }
  if (eol === '\r\n') updated = updated.replace(/\n/g, '\r\n');
  if (updated === original) return { output: `No changes: the replacement produced identical content in ${t.rel}.` };

  const approval = await ctx.requestApproval({
    kind: 'write',
    note: `Edit ${t.rel}`,
    outsideWorkspace: !t.inside,
    diff: { target: vscode.Uri.file(t.abs), original, proposed: updated, title: `${path.basename(t.abs)}: proposed edit (Local AI Agent)` },
  });
  if (!approval.approved) return rejected('write', approval);
  await writeText(t.abs, updated);
  return withFeedback({ output: `Edited ${t.rel}: replaced ${replaced} occurrence${replaced === 1 ? '' : 's'}.` }, approval);
}

/** Finds `needle` line by line ignoring trailing whitespace; returns the range only for a unique match. */
function findIgnoringTrailingWhitespace(text: string, needle: string): { start: number; end: number } | undefined {
  const lines = text.split('\n');
  const want = needle.split('\n').map((l) => l.trimEnd());
  while (want.length && !want[0].trim()) want.shift();
  while (want.length && !want[want.length - 1].trim()) want.pop();
  if (!want.length) return undefined;
  const offsets: number[] = [];
  let o = 0;
  for (const l of lines) {
    offsets.push(o);
    o += l.length + 1;
  }
  let found: { start: number; end: number } | undefined;
  let matches = 0;
  for (let i = 0; i + want.length <= lines.length; i++) {
    let ok = true;
    for (let j = 0; j < want.length; j++) {
      if (lines[i + j].trimEnd() !== want[j]) {
        ok = false;
        break;
      }
    }
    if (ok) {
      matches++;
      const lastLine = i + want.length - 1;
      found = { start: offsets[i], end: offsets[lastLine] + lines[lastLine].length };
    }
  }
  return matches === 1 ? found : undefined;
}

async function runCommandTool(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
  const command = typeof args.command === 'string' ? args.command.trim() : '';
  if (!command) throw new Error('The "command" argument is required.');
  let cwd = ctx.root ?? os.homedir();
  let cwdNote = '';
  if (typeof args.cwd === 'string' && args.cwd.trim()) {
    const t = resolveTarget(ctx, args.cwd);
    cwd = t.abs;
    cwdNote = ` (in ${t.rel})`;
  }
  const approval = await ctx.requestApproval({ kind: 'command', note: `${command}${cwdNote}` });
  if (!approval.approved) return rejected('command', approval);
  const result = await runShell(command, cwd, ctx);
  return withFeedback({ output: result.output, fullOutput: result.full }, approval);
}

async function fetchUrlTool(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
  const url = checkWebUrl(args.url);
  // Judged by the name alone before asking: looking the name up would already send it to a DNS server,
  // and a model tricked by a page could hide data in the name.
  const localByName = isPrivateHost(url);
  const approval = await ctx.requestApproval({
    kind: 'web',
    note: url,
    // A page could ask the model to probe the user's own network: those addresses always ask.
    force: localByName,
    warning: localByName ? 'This address is on your computer or local network.' : undefined,
  });
  if (!approval.approved) return rejected('web', approval);
  // After approval: a public-looking name may still point into the local network.
  if (!localByName && (await isPrivateTarget(url))) {
    const again = await ctx.requestApproval({
      kind: 'web',
      note: url,
      force: true,
      warning: 'This name points to an address on your computer or local network.',
    });
    if (!again.approved) return rejected('web', again);
  }
  // A public page that redirects into the local network needs its own approval.
  const page = await fetchWebPage(url, ctx.signal, async (next) => {
    if (!(await isPrivateTarget(next))) return true;
    const again = await ctx.requestApproval({
      kind: 'web',
      note: `${next} (redirected from ${url})`,
      force: true,
      warning: 'The page redirects to an address on your computer or local network.',
    });
    return again.approved;
  });
  const header = [
    `URL: ${page.url}`,
    `Status: ${page.status}${page.contentType ? ` (${page.contentType.split(';')[0]})` : ''}`,
    page.title ? `Title: ${page.title}` : '',
  ].filter(Boolean);
  const full = `${header.join('\n')}\n\n${page.text || '(The page has no readable text.)'}${page.truncated ? '\n\n(Only the first 5 MB were downloaded.)' : ''}`;
  const output = full.length > ctx.maxOutputChars ? `${full.slice(0, ctx.maxOutputChars)}\n…(shortened)` : full;
  return withFeedback({ output, fullOutput: output === full ? undefined : full }, approval);
}

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g;
const MAX_FULL_OUTPUT = 2_000_000;

/** Runs a command; `output` is shortened to the context budget, `full` keeps (up to 2 MB of) everything. */
function runShell(command: string, cwd: string, ctx: ToolContext): Promise<{ output: string; full?: string }> {
  const shell = resolveShell(ctx.commandShell);
  return new Promise((done) => {
    const resolve = (output: string, full?: string) => done({ output, full });
    let child: ChildProcess;
    try {
      child = spawn(shell.file, shell.args(command), {
        cwd,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat', PAGER: 'cat', NO_COLOR: '1' },
        windowsVerbatimArguments: shell.verbatim,
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (e) {
      resolve(`Failed to start the command: ${(e as Error).message}`);
      return;
    }
    const collector = new OutputCollector(ctx.maxOutputChars);
    const onData = (b: Buffer) => {
      const s = b.toString('utf8').replace(ANSI, '');
      collector.push(s);
      ctx.onOutput?.(s);
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);

    let stopReason: string | undefined;
    const stop = (reason: string) => {
      if (stopReason) return;
      stopReason = reason;
      killTree(child);
    };
    const timer = setTimeout(() => stop(`timed out after ${ctx.commandTimeoutSeconds}s and was stopped`), ctx.commandTimeoutSeconds * 1000);
    const onAbort = () => stop('was cancelled by the user');
    ctx.signal.addEventListener('abort', onAbort, { once: true });

    let settled = false;
    const finish = (text: string, full?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ctx.signal.removeEventListener('abort', onAbort);
      resolve(text, full);
    };
    child.on('error', (err) => finish(`Failed to start the command with ${shell.label}: ${err.message}`));
    child.on('close', (code, signal) => {
      const status = stopReason ? `The command ${stopReason}.` : `Exit code: ${code ?? signal ?? 'unknown'}`;
      const out = collector.text().trim();
      const full = collector.dropped ? `${status}\n${collector.full.trim()}` : undefined;
      finish(`${status}\n${out || '(no output)'}`, full);
    });
  });
}

function killTree(child: ChildProcess): void {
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

/** Keeps the beginning and the end of long command output (plus the complete text, up to a limit). */
class OutputCollector {
  private head = '';
  private tail = '';
  dropped = 0;
  full = '';

  constructor(private readonly max: number) {}

  push(s: string): void {
    if (this.full.length < MAX_FULL_OUTPUT) this.full += s.slice(0, MAX_FULL_OUTPUT - this.full.length);
    const headMax = Math.floor(this.max * 0.4);
    if (this.head.length < headMax) {
      const take = s.slice(0, headMax - this.head.length);
      this.head += take;
      s = s.slice(take.length);
    }
    if (!s) return;
    this.tail += s;
    const tailMax = this.max - headMax;
    if (this.tail.length > tailMax) {
      this.dropped += this.tail.length - tailMax;
      this.tail = this.tail.slice(this.tail.length - tailMax);
    }
  }

  text(): string {
    return this.dropped ? `${this.head}\n…[${this.dropped} characters of output omitted]…\n${this.tail}` : this.head + this.tail;
  }
}
