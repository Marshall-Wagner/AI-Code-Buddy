import { ChatMessage, ToolCall } from '../types';

/**
 * Tier-1 compaction: shrinks the history without asking the model.
 *
 *  - Superseded file content: when the conversation later contains a complete copy of a file (a full
 *    read_file result or a write_file), earlier reads of that file and earlier write_file contents are
 *    replaced by a short note. Coding agents re-read the same files constantly, so this is often the
 *    largest saving, and nothing is lost because the newer copy is still there.
 *  - Old bulky output: results of run_command / search_files / list_files older than the protected
 *    recent messages keep only their beginning and end.
 *
 * Runs only when compacting, so the prompt prefix stays byte-identical (cacheable) between compactions.
 */

export interface PruneOptions {
  /** Index of the first "recent" message; old command/search output is only trimmed before it. */
  protectFrom: number;
  /** Old command/search/list output longer than this is trimmed. */
  maxOldOutputChars?: number;
  platform?: string;
  /**
   * Observation masking (small context windows): every tool result except the most recent `keepRecent`
   * is replaced by a one-line note. `store` keeps the full text retrievable (returns an output id).
   */
  mask?: {
    keepRecent: number;
    minChars: number;
    /**
     * Results at or after this index stay visible too: the recent work the model is in the middle of. Without
     * it (manual /compact) only the last `keepRecent` results stay.
     */
    protectFrom?: number;
    store?: (toolName: string, content: string) => number | undefined;
  };
}

export interface PruneResult {
  history: ChatMessage[];
  supersededReads: number;
  supersededWrites: number;
  trimmedOutputs: number;
  /** Images removed from older user messages (each costs hundreds of tokens). */
  droppedImages: number;
  /** Older tool results hidden by observation masking. */
  maskedOutputs: number;
  changed: boolean;
}

export const SUPERSEDED_NOTE = 'omitted to save context: a newer copy of this file appears later in the conversation';
const TRIM_MARK = 'characters of older output removed to save context';
export const MASK_MARK = 'Older output hidden to save context';
/** read_file results that show only an outline are not a complete copy of the file. */
export const OUTLINE_MARK = '[Outline only]';
const TRIMMABLE = new Set(['run_command', 'search_files', 'list_files']);

interface CallInfo {
  call: ToolCall;
  assistantIndex: number;
  args?: Record<string, unknown>;
  resultIndex?: number;
}

export function pruneHistory(history: ChatMessage[], opts: PruneOptions): PruneResult {
  const platform = opts.platform ?? process.platform;
  const maxOld = opts.maxOldOutputChars ?? 1200;
  const calls = new Map<string, CallInfo>();
  history.forEach((m, i) => {
    if (m.role === 'assistant') {
      for (const c of m.tool_calls ?? []) calls.set(c.id, { call: c, assistantIndex: i, args: parseArgs(c.function.arguments) });
    } else if (m.role === 'tool') {
      const info = calls.get(m.tool_call_id);
      if (info) info.resultIndex = i;
    }
  });
  const fileKey = (p: unknown) => (typeof p === 'string' && p.trim() ? normalizePath(p, platform) : undefined);
  const resultOf = (info: CallInfo) => (info.resultIndex === undefined ? '' : history[info.resultIndex].content);

  // Latest position at which the complete content of each file is in the conversation.
  const latest = new Map<string, number>();
  for (const info of calls.values()) {
    const file = fileKey(info.args?.path);
    if (!file || info.resultIndex === undefined) continue;
    const name = info.call.function.name;
    const result = resultOf(info);
    const snapshot =
      (name === 'read_file' &&
        isFullRead(info.args) &&
        isSuccess(result) &&
        !result.includes('[Truncated at line') &&
        !result.includes(OUTLINE_MARK) &&
        !result.includes(MASK_MARK)) ||
      (name === 'write_file' && /^(Created|Updated|No changes)/.test(result));
    if (snapshot && info.resultIndex > (latest.get(file) ?? -1)) latest.set(file, info.resultIndex);
  }

  const out = history.slice();
  const newArgs = new Map<string, string>();
  let supersededReads = 0;
  let supersededWrites = 0;
  let trimmedOutputs = 0;

  for (const [id, info] of calls) {
    if (info.resultIndex === undefined) continue;
    const name = info.call.function.name;
    const file = fileKey(info.args?.path);
    const newest = file ? latest.get(file) : undefined;
    const result = resultOf(info);

    if (newest !== undefined && info.resultIndex < newest) {
      if (name === 'read_file' && isSuccess(result) && !result.includes(SUPERSEDED_NOTE)) {
        const header = result.split('\n', 1)[0];
        out[info.resultIndex] = { role: 'tool', tool_call_id: id, content: `${header}\n[Content ${SUPERSEDED_NOTE}.]` };
        supersededReads++;
        continue;
      }
      if (name === 'write_file' && typeof info.args?.content === 'string' && info.args.content.length > 200) {
        newArgs.set(id, JSON.stringify({ ...info.args, content: `[${SUPERSEDED_NOTE}]` }));
        supersededWrites++;
        continue;
      }
    }

    if (TRIMMABLE.has(name) && info.resultIndex < opts.protectFrom && result.length > maxOld && !result.includes(TRIM_MARK)) {
      const head = result.slice(0, Math.floor(maxOld * 0.6));
      const tail = result.slice(-Math.floor(maxOld * 0.3));
      const omitted = result.length - head.length - tail.length;
      out[info.resultIndex] = { role: 'tool', tool_call_id: id, content: `${head}\n…[${omitted} ${TRIM_MARK}]…\n${tail}` };
      trimmedOutputs++;
    }
  }

  if (newArgs.size) {
    out.forEach((m, i) => {
      if (m.role !== 'assistant' || !m.tool_calls?.some((c) => newArgs.has(c.id))) return;
      out[i] = {
        ...m,
        tool_calls: m.tool_calls.map((c) => (newArgs.has(c.id) ? { ...c, function: { ...c.function, arguments: newArgs.get(c.id)! } } : c)),
      };
    });
  }

  // Observation masking: hide older tool results (they can be re-read / re-fetched), never the recent work.
  let maskedOutputs = 0;
  if (opts.mask) {
    const toolIdx = out.map((m, i) => (m.role === 'tool' ? i : -1)).filter((i) => i >= 0);
    const recentFrom = opts.mask.protectFrom ?? Infinity;
    const maskable = toolIdx.slice(0, Math.max(0, toolIdx.length - opts.mask.keepRecent)).filter((i) => i < recentFrom);
    for (const i of maskable) {
      const m = out[i];
      if (m.role !== 'tool' || m.content.length < opts.mask.minChars) continue;
      if (m.content.includes(MASK_MARK) || m.content.includes(SUPERSEDED_NOTE)) continue;
      const name = calls.get(m.tool_call_id)?.call.function.name ?? 'tool';
      // A file is read again anyway; other results keep a preview, so the model still knows what it found.
      const header = name === 'read_file' ? m.content.split('\n', 1)[0].slice(0, 200) : preview(m.content);
      let how: string;
      if (name === 'read_file') how = 'read the file again if you need it';
      else {
        const already = /saved as output #(\d+)/.exec(m.content);
        const id = already ? Number(already[1]) : opts.mask.store?.(name, history[i].content);
        how = id !== undefined ? `use read_output with id ${id} to see it again` : 'run the tool again if you need it';
      }
      out[i] = { role: 'tool', tool_call_id: m.tool_call_id, content: `${header}\n[${MASK_MARK}: ${how}.]` };
      maskedOutputs++;
    }
  }

  // Images in older user messages: the model has already looked at them.
  let droppedImages = 0;
  out.forEach((m, i) => {
    if (m.role !== 'user' || !m.images?.length || i >= opts.protectFrom) return;
    const names = m.images.map((img) => img.name).join(', ');
    droppedImages += m.images.length;
    out[i] = { role: 'user', content: `${m.content}\n[Attached image(s) removed to save context: ${names}]` };
  });

  const changed = supersededReads + supersededWrites + trimmedOutputs + droppedImages + maskedOutputs > 0;
  return { history: changed ? out : history, supersededReads, supersededWrites, trimmedOutputs, droppedImages, maskedOutputs, changed };
}

/** The first lines of a hidden output ("Exit code: 0" alone says nothing about what was found). */
function preview(content: string): string {
  const lines = content.split('\n').slice(0, 4).join('\n');
  return `${lines.length > 240 ? lines.slice(0, 240) : lines}\n…`;
}

function parseArgs(raw: string): Record<string, unknown> | undefined {
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

function normalizePath(p: string, platform: string): string {
  const s = p.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  return platform === 'win32' ? s.toLowerCase() : s;
}

function isFullRead(args: Record<string, unknown> | undefined): boolean {
  const start = args?.start_line;
  return (start === undefined || start === null || Number(start) <= 1) && (args?.end_line === undefined || args?.end_line === null);
}

function isSuccess(result: string): boolean {
  return !!result && !/^(Error|The user declined|Not executed)/.test(result);
}
