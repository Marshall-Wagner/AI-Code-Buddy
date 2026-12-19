import { ChatMessage } from '../types';
import { clamp, estimateTextTokens } from './tokens';

/** Sends one summarization request to the model and returns its answer. */
export type Summarizer = (system: string, user: string, maxTokens: number) => Promise<string>;

export interface CompactionInput {
  history: ChatMessage[];
  previousSummary?: string;
  originalTask?: string;
  contextWindow: number;
  /** Keep less recent history (prompt already over the hard limit, or the server reported an overflow). */
  aggressive?: boolean;
  /** Summarize everything before the latest user message even if it would still fit (manual "Compact"). */
  force?: boolean;
  /** Token budget for recent messages kept verbatim. Default: 30% of the window (15% when aggressive). */
  keepTokens?: number;
  /** Hard cap for the kept messages; large tool output is trimmed to meet it. Default: 50% (35%). */
  maxTailTokens?: number;
  /** Calibrated per-message token estimate. */
  estimate: (m: ChatMessage) => number;
  /** actual/estimated token ratio learned from the server, used to size summarization requests. */
  tokenRatio?: number;
  summarize: Summarizer;
  /** A summary the model already wrote in-context (prompt-cache reuse); skips the transcript summarizer. */
  precomputedSummary?: string;
  /** What the user asked the summary to focus on (/compact <focus>). */
  focus?: string;
  /** Kept verbatim in the summary block: the model's task notes, the agreed plan, and an archive hint. */
  pinned?: PinnedContext;
  signal?: AbortSignal;
}

export interface CompactionResult {
  history: ChatMessage[];
  summary?: string;
  summarizedMessages: number;
  trimmedMessages: number;
  usedFallback: boolean;
  error?: string;
}

export const SUMMARY_SYSTEM_PROMPT = `You condense the working memory of an AI coding assistant. You get the existing summary (if any) and a transcript of older conversation messages. Write ONE updated summary that replaces both, so the assistant can continue the task without the original messages.

Use these sections with concise bullet points:
## Goal
## Key facts and decisions
## Files (paths and what was read, created or changed)
## Commands and results
## Current state
## Next steps

Rules: keep exact file paths, identifiers, error messages and user preferences. Drop small talk and redundant tool output. Never invent details. Stay under {WORDS} words. Output only the summary.`;

/**
 * Asked as the next turn of the real conversation, so the server can reuse the KV/prompt cache of everything
 * it has already processed and only has to generate the summary.
 */
export const IN_CONTEXT_SUMMARY_PROMPT = `[Context compaction] The conversation must be shortened to fit the context window. Do not call any tools. Write a summary of everything so far that will replace the earlier messages, so you can continue the task seamlessly.

Use these sections with concise bullet points:
## Goal
## Key facts and decisions
## Files (exact paths; what was read, created or changed)
## Commands and results
## Current state
## Next steps

Keep exact file paths, identifiers, error messages and user preferences. Never invent details. Stay under {WORDS} words. Output only the summary.`;

export const SUMMARY_MARKER = '[Conversation summary]';
const SUMMARY_SEPARATOR = '\n\n---\n\n';

export const CONTINUE_PROMPT = 'Continue the task from where you left off.';

/** Number of words a summary may use for this context window. */
export function summaryWordBudget(contextWindow: number): number {
  return Math.round(clamp(contextWindow * 0.05, 150, 1200));
}

/** Removes a summary block added by attachSummary, returning the original message text. */
export function stripSummaryBlock(content: string): string {
  if (!content.startsWith(SUMMARY_MARKER)) return content;
  const i = content.indexOf(SUMMARY_SEPARATOR);
  return i >= 0 ? content.slice(i + SUMMARY_SEPARATOR.length) : '';
}

export interface PinnedContext {
  /** Notes the model keeps with update_task_notes. */
  notes?: string;
  /** The plan agreed in Plan mode. */
  plan?: string;
  /** Whether compacted messages can be searched with the recall tool. */
  archived?: boolean;
}

/**
 * Puts the summary at the start of the first kept user message (not in the system prompt), so the system
 * prompt and tool definitions stay byte-identical and remain cached by the server after compaction.
 */
export function attachSummary(summary: string, originalTask: string | undefined, tail: ChatMessage[], pinned: PinnedContext = {}): ChatMessage[] {
  const parts = [
    `${SUMMARY_MARKER} Earlier messages were compacted to fit the context window.${
      pinned.archived ? ' They are archived: use the recall tool to look up details (file contents, outputs, decisions).' : ''
    }`,
  ];
  if (originalTask?.trim()) parts.push(`Original request from the user:\n${originalTask.trim()}`);
  if (pinned.plan?.trim()) parts.push(`Agreed plan (from Plan mode):\n${pinned.plan.trim()}`);
  if (pinned.notes?.trim()) parts.push(`Your task notes (keep them up to date with update_task_notes):\n${pinned.notes.trim()}`);
  parts.push(`Summary of the work so far:\n${summary.trim()}`);
  const block = parts.join('\n\n');
  const first = tail[0];
  if (first?.role === 'user') {
    const rest = stripSummaryBlock(first.content);
    return [{ role: 'user', content: `${block}${SUMMARY_SEPARATOR}${rest || CONTINUE_PROMPT}` }, ...tail.slice(1)];
  }
  return [{ role: 'user', content: `${block}${SUMMARY_SEPARATOR}${CONTINUE_PROMPT}` }, ...tail];
}

/**
 * Index where the kept "tail" of the history starts. The tail holds the most recent messages that fit in
 * `keepBudget` tokens and never starts with a tool result (which would orphan it from its tool call).
 * If even the latest message group exceeds the budget, that group is kept anyway.
 */
export function findCompactionBoundary(history: ChatMessage[], keepBudget: number, estimate: (m: ChatMessage) => number): number {
  let tokens = 0;
  let boundary = history.length;
  for (let i = history.length - 1; i >= 0; i--) {
    tokens += estimate(history[i]);
    if (tokens > keepBudget) break;
    if (history[i].role !== 'tool') boundary = i;
  }
  if (boundary === history.length) {
    for (let i = history.length - 1; i >= 0; i--) {
      if (history[i].role !== 'tool') return i;
    }
    return 0;
  }
  return boundary;
}

export async function compactConversation(input: CompactionInput): Promise<CompactionResult> {
  const { history, contextWindow, estimate } = input;
  const keepBudget = input.keepTokens ?? Math.floor(contextWindow * (input.aggressive ? 0.15 : 0.3));
  const maxTail = Math.max(keepBudget, input.maxTailTokens ?? Math.floor(contextWindow * (input.aggressive ? 0.35 : 0.5)));
  let boundary = findCompactionBoundary(history, keepBudget, estimate);
  if (input.force) {
    const lastUser = lastIndexOfRole(history, 'user');
    if (lastUser > boundary) boundary = lastUser;
  }

  const head = history.slice(0, boundary);
  let tail = history.slice(boundary);
  let summary = input.previousSummary;
  let usedFallback = false;
  let error: string | undefined;

  if (head.length > 0) {
    if (input.precomputedSummary?.trim()) {
      summary = input.precomputedSummary.trim();
    } else {
      try {
        summary = await summarizeMessages(head, input);
      } catch (e) {
        if (input.signal?.aborted) throw e;
        error = e instanceof Error ? e.message : String(e);
        summary = fallbackSummary(input.previousSummary, head);
        usedFallback = true;
      }
    }
    // The summary goes into the first kept user message (chat templates expect a user turn first).
    tail = attachSummary(summary ?? '', input.originalTask, tail, input.pinned);
  }

  const shrunk = shrinkToFit(tail, maxTail, estimate);
  return {
    history: shrunk.messages,
    summary,
    summarizedMessages: head.length,
    trimmedMessages: shrunk.trimmed,
    usedFallback,
    error,
  };
}

async function summarizeMessages(head: ChatMessage[], input: CompactionInput): Promise<string> {
  const ctx = input.contextWindow;
  const ratio = Math.max(1, input.tokenRatio ?? 1);
  const maxSummaryTokens = Math.round(clamp(ctx * 0.2, 400, 4096));
  const words = summaryWordBudget(ctx);
  const system =
    SUMMARY_SYSTEM_PROMPT.replace('{WORDS}', String(words)) + (input.focus ? `\n\nThe user asked the summary to focus on: ${input.focus}` : '');
  const task = input.originalTask ? clipMiddle(input.originalTask, 1500) : '';
  const summaryAllowance = Math.max(estimateTextTokens(input.previousSummary), words * 2);
  const fixed = estimateTextTokens(system) + estimateTextTokens(task) + summaryAllowance + 150;
  const chunkBudget = Math.max(256, Math.floor((ctx * 0.9) / ratio) - maxSummaryTokens - fixed);
  const toolChars = Math.round(clamp(chunkBudget * 3.5 * 0.3, 300, 6000));
  const chunks = chunkEntries(renderTranscript(head, toolChars), chunkBudget);

  let summary = input.previousSummary?.trim() ?? '';
  for (const chunk of chunks) {
    if (input.signal?.aborted) throw new Error('Cancelled');
    const parts: string[] = [];
    if (task) parts.push(`Original user request (for reference):\n${task}`);
    parts.push(summary ? `Existing summary:\n${summary}` : 'Existing summary: (none yet)');
    parts.push(`Older conversation messages to fold into the summary:\n\n${chunk}`);
    parts.push('Write the updated summary now.');
    const out = (await input.summarize(system, parts.join('\n\n---\n\n'), maxSummaryTokens)).trim();
    if (!out) throw new Error('The model returned an empty summary.');
    summary = out;
  }
  return clipMiddle(summary, Math.round(ctx * 0.25 * 3.5));
}

/** Renders messages as plain-text transcript entries for the summarizer. */
export function renderTranscript(messages: ChatMessage[], maxToolChars: number): string[] {
  const toolNames = new Map<string, string>();
  const out: string[] = [];
  for (const m of messages) {
    switch (m.role) {
      case 'user': {
        // The previous summary is passed to the summarizer separately.
        const text = stripSummaryBlock(m.content);
        const images = m.images?.length ? `\n[attached image(s): ${m.images.map((i) => i.name).join(', ')}]` : '';
        if ((text.trim() && text !== CONTINUE_PROMPT) || images) out.push(`USER:\n${text}${images}`);
        break;
      }
      case 'assistant': {
        const parts: string[] = [];
        if (m.content.trim()) parts.push(`ASSISTANT:\n${m.content.trim()}`);
        for (const tc of m.tool_calls ?? []) {
          toolNames.set(tc.id, tc.function.name);
          parts.push(`ASSISTANT called ${tc.function.name}(${clipMiddle(tc.function.arguments, 800)})`);
        }
        if (parts.length) out.push(parts.join('\n'));
        break;
      }
      case 'tool':
        out.push(`RESULT of ${toolNames.get(m.tool_call_id) ?? 'tool'}:\n${clipMiddle(m.content, maxToolChars)}`);
        break;
      case 'system':
        break;
    }
  }
  return out;
}

/** Groups transcript entries into chunks of at most `maxTokens` (estimated); oversized entries are split. */
export function chunkEntries(entries: string[], maxTokens: number): string[] {
  const chunks: string[] = [];
  let current: string[] = [];
  let currentTokens = 0;
  const flush = () => {
    if (current.length) chunks.push(current.join('\n\n'));
    current = [];
    currentTokens = 0;
  };
  for (const entry of entries) {
    for (const piece of splitLong(entry, maxTokens)) {
      const t = estimateTextTokens(piece) + 2;
      if (currentTokens + t > maxTokens) flush();
      current.push(piece);
      currentTokens += t;
    }
  }
  flush();
  return chunks;
}

function splitLong(text: string, maxTokens: number): string[] {
  const tokens = estimateTextTokens(text);
  if (tokens <= maxTokens) return [text];
  const parts = Math.ceil(tokens / Math.max(1, maxTokens * 0.9));
  const size = Math.ceil(text.length / parts);
  const out: string[] = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out;
}

/** Used when the model cannot produce a summary: keeps the user's requests and the list of tool calls. */
export function fallbackSummary(previous: string | undefined, head: ChatMessage[]): string {
  const lines: string[] = [];
  if (previous?.trim()) lines.push(previous.trim(), '');
  lines.push('## Older messages (condensed automatically)');
  for (const m of head) {
    const userText = m.role === 'user' ? stripSummaryBlock(m.content) : '';
    if (m.role === 'user' && userText.trim() && userText !== CONTINUE_PROMPT) lines.push(`- User: ${oneLine(userText, 400)}`);
    else if (m.role === 'assistant') {
      if (m.content.trim()) lines.push(`- Assistant: ${oneLine(m.content, 200)}`);
      for (const tc of m.tool_calls ?? []) lines.push(`- Tool ${tc.function.name}: ${oneLine(tc.function.arguments, 150)}`);
    }
  }
  return clipMiddle(lines.join('\n'), 8000);
}

/**
 * Trims large tool results (and large string arguments of past tool calls), then — if still needed — every
 * message except the latest, until the messages fit in `targetTokens`.
 */
export function shrinkToFit(
  messages: ChatMessage[],
  targetTokens: number,
  estimate: (m: ChatMessage) => number,
): { messages: ChatMessage[]; trimmed: number } {
  const total = (ms: ChatMessage[]) => ms.reduce((s, m) => s + estimate(m), 0);
  if (total(messages) <= targetTokens) return { messages, trimmed: 0 };
  const limits = [16000, 8000, 4000, 2000, 1000, 500];
  let best = { messages, trimmed: 0 };
  const last = messages.length - 1;
  for (const stage of ['tool', 'all'] as const) {
    for (const limit of limits) {
      // Stage 1: tool results and past tool-call arguments (e.g. whole files passed to write_file).
      // Stage 2: also user/assistant text, except the latest message unless it is a tool result.
      best = trimMessages(messages, limit, (m, i) =>
        stage === 'tool'
          ? { content: m.role === 'tool', args: true }
          : { content: i < last || m.role === 'tool', args: true },
      );
      if (total(best.messages) <= targetTokens) return best;
    }
  }
  return best;
}

function trimMessages(
  messages: ChatMessage[],
  limit: number,
  what: (m: ChatMessage, i: number) => { content: boolean; args: boolean },
): { messages: ChatMessage[]; trimmed: number } {
  let trimmed = 0;
  const out = messages.map((m, i): ChatMessage => {
    const allow = what(m, i);
    let next: ChatMessage = m;
    if (allow.args && next.role === 'assistant' && next.tool_calls?.length) {
      const original = next.tool_calls;
      const calls = original.map((tc) => {
        const args = clipJsonStrings(tc.function.arguments, limit);
        return args === tc.function.arguments ? tc : { ...tc, function: { ...tc.function, arguments: args } };
      });
      if (calls.some((c, j) => c !== original[j])) next = { ...next, tool_calls: calls };
    }
    if (allow.content && next.content.length > limit) {
      next = { ...next, content: clipMiddle(next.content, limit) } as ChatMessage;
    }
    if (next !== m) trimmed++;
    return next;
  });
  return { messages: out, trimmed };
}

/** Shortens long string values inside a JSON arguments object while keeping it valid JSON. */
function clipJsonStrings(json: string, limit: number): string {
  if (json.length <= limit) return json;
  try {
    const obj = JSON.parse(json);
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
      for (const key of Object.keys(obj)) {
        if (typeof obj[key] === 'string' && obj[key].length > limit / 2) obj[key] = clipMiddle(obj[key], Math.floor(limit / 2));
      }
      return JSON.stringify(obj);
    }
  } catch {
    // fall through
  }
  return JSON.stringify({ note: 'arguments trimmed to save context' });
}

export function clipMiddle(s: string, max: number): string {
  if (s.length <= max) return s;
  const head = Math.floor(max * 0.7);
  const tail = Math.max(0, max - head);
  return `${s.slice(0, head)}\n…[${s.length - head - tail} characters omitted]…\n${tail > 0 ? s.slice(-tail) : ''}`;
}

function oneLine(s: string, max: number): string {
  const flat = s.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

function lastIndexOfRole(history: ChatMessage[], role: ChatMessage['role']): number {
  for (let i = history.length - 1; i >= 0; i--) if (history[i].role === role) return i;
  return -1;
}
