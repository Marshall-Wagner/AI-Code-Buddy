/** Turns a chat session into a Markdown or JSON file. No VS Code dependencies, so it can be unit-tested. */
import * as os from 'os';
import * as path from 'path';
import { UiItem } from './protocol';
import { ChatMessage } from './types';

export type ChatFormat = 'markdown' | 'json';

export const FORMAT_EXTENSIONS: Record<ChatFormat, string> = { markdown: '.md', json: '.json' };

export interface ChatExportMeta {
  title: string;
  savedAt: Date;
  profileName: string;
  providerKind: string;
  baseUrl: string;
  model?: string;
  contextWindow: number;
  contextDescription: string;
}

export interface ConversationSnapshot {
  history: ChatMessage[];
  summary?: string;
  originalTask?: string;
}

/** Title of the session: the original request, or the first user message. */
export function chatTitle(items: UiItem[], originalTask?: string): string {
  const first = originalTask ?? items.find((i) => i.type === 'user')?.text ?? '';
  const line = first.replace(/\s+/g, ' ').trim();
  if (!line) return 'Chat session';
  return line.length > 80 ? `${line.slice(0, 80).trimEnd()}…` : line;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatDateTime(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export const DEFAULT_FILE_NAME_TEMPLATE = 'chat-{date}-{time}-{title}';

function slugify(text: string, words = 6, max = 40): string {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .split('-')
    .filter(Boolean)
    .slice(0, words)
    .join('-')
    .slice(0, max)
    .replace(/-+$/, '');
}

/**
 * File name (without extension) from a pattern: {date} 2026-12-18, {time} 1432, {title} the first words of
 * the task, {workspace} the folder name. The default gives e.g. "chat-2026-12-18-1432-refactor-the-parser".
 */
export function suggestFileBase(title: string, date: Date, template = DEFAULT_FILE_NAME_TEMPLATE, workspace = ''): string {
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const time = `${pad(date.getHours())}${pad(date.getMinutes())}`;
  const slug = slugify(title);
  const values: Record<string, string> = {
    date: day,
    time,
    title: slug === 'chat-session' ? '' : slug,
    workspace: slugify(workspace, 4, 30),
  };
  const name = (template.trim() || DEFAULT_FILE_NAME_TEMPLATE)
    .replace(/\{(date|time|title|workspace)\}/gi, (_m, key: string) => values[key.toLowerCase()])
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    // Separators left over from empty placeholders.
    .replace(/([-_ .])[-_ .]+/g, '$1')
    .replace(/^[-_ .]+|[-_ .]+$/g, '');
  return name || `chat-${day}-${time}`;
}

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/**
 * Cleans a user-entered file name: path separators and characters Windows does not allow are replaced,
 * and the extension is made to match the format.
 */
export function normalizeFileName(input: string, format: ChatFormat): string {
  const ext = FORMAT_EXTENSIONS[format];
  let name = input
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .replace(/[. ]+$/, '');
  const lower = name.toLowerCase();
  const accepted = format === 'markdown' ? ['.md', '.markdown', '.txt'] : ['.json'];
  const other = format === 'markdown' ? ['.json'] : ['.md', '.markdown'];
  const known = [...accepted, ...other].find((e) => lower.endsWith(e));
  const stem = known ? name.slice(0, -known.length) : name;
  if (!stem || /^[-.\s]*$/.test(stem)) throw new Error('Enter a file name.');
  if (!known || !accepted.includes(known)) name = stem + ext;
  if (RESERVED.test(stem)) throw new Error(`"${stem}" is a reserved name on Windows. Choose another file name.`);
  if (name.length > 200) throw new Error('The file name is too long.');
  return name;
}

/** Resolves the folder field: "~" is the home folder, relative paths are relative to the workspace. */
export function resolveFolder(input: string, workspaceRoot: string | undefined, home: string = os.homedir()): string {
  let folder = input.trim().replace(/^["']|["']$/g, '');
  if (!folder) throw new Error('Enter a folder.');
  if (folder === '~' || folder.startsWith('~/') || folder.startsWith('~\\')) folder = path.join(home, folder.slice(1));
  if (!path.isAbsolute(folder)) {
    if (!workspaceRoot) throw new Error('Use an absolute folder path (no workspace folder is open).');
    folder = path.resolve(workspaceRoot, folder);
  }
  return path.normalize(folder);
}

/** Default folder: "chat-sessions" in the workspace, or in the home folder without a workspace. */
export function defaultSaveFolder(workspaceRoot: string | undefined, home: string = os.homedir()): string {
  return workspaceRoot ? path.join(workspaceRoot, 'chat-sessions') : path.join(home, 'ai-code-buddy-chats');
}

/** A code fence longer than any backtick run inside the content, so the content cannot close it early. */
function fenced(content: string, lang = ''): string {
  const longest = Math.max(0, ...(content.match(/`+/g) ?? []).map((m) => m.length));
  const ticks = '`'.repeat(Math.max(3, longest + 1));
  return `${ticks}${lang}\n${content.replace(/\s+$/, '')}\n${ticks}`;
}

function quote(text: string): string {
  return text
    .split('\n')
    .map((l) => `> ${l}`.trimEnd())
    .join('\n');
}

const STATUS_TEXT: Record<string, string> = {
  done: 'done',
  error: 'failed',
  rejected: 'rejected',
  running: 'interrupted',
  approval: 'not approved',
};

export function renderChatMarkdown(meta: ChatExportMeta, items: UiItem[]): string {
  const out: string[] = [`# ${meta.title.replace(/\n/g, ' ')}`, ''];
  out.push(`- **Saved:** ${formatDateTime(meta.savedAt)}`);
  if (meta.model) out.push(`- **Model:** ${meta.model}`);
  out.push(`- **Server:** ${meta.profileName} (${meta.providerKind === 'lmstudio' ? 'LM Studio' : 'OpenAI-compatible'}, ${meta.baseUrl})`);
  out.push(`- **Context window:** ${meta.contextWindow.toLocaleString('en-US')} tokens`);
  out.push('', '---', '');

  let lastSpeaker: 'user' | 'assistant' | undefined;
  for (const item of items) {
    switch (item.type) {
      case 'user':
        out.push('## You', '');
        if (item.quote?.text.trim()) {
          out.push(`_Quoted from ${item.quote.from === 'user' ? 'your message' : 'the reply'}:_`, '', quote(item.quote.text.trim()), '');
        }
        if (item.text.trim()) out.push(item.text.trim(), '');
        if (item.images?.length) out.push(`_Attached image${item.images.length === 1 ? '' : 's'}: ${item.images.map((i) => i.name).join(', ')}_`, '');
        lastSpeaker = 'user';
        break;
      case 'assistant':
        if (!item.text.trim() && !item.reasoning.trim()) break;
        if (lastSpeaker !== 'assistant') out.push('## Assistant', '');
        if (item.reasoning.trim()) {
          out.push('<details>', '<summary>Thinking</summary>', '', fenced(item.reasoning.trim(), 'text'), '', '</details>', '');
        }
        if (item.text.trim()) out.push(item.text.trim(), '');
        lastSpeaker = 'assistant';
        break;
      case 'tool': {
        if (lastSpeaker !== 'assistant') out.push('## Assistant', '');
        const summary = item.summary ? ` ${item.summary.replace(/\n/g, ' ')}` : '';
        out.push(`**Tool \`${item.name}\`**${summary} _(${STATUS_TEXT[item.status] ?? item.status})_`, '');
        out.push('<details>', '<summary>Arguments and output</summary>', '', fenced(item.args || '{}', 'json'), '');
        if (item.output.trim()) out.push(fenced(item.output, 'text'), '');
        out.push('</details>', '');
        lastSpeaker = 'assistant';
        break;
      }
      case 'notice': {
        const label = item.level === 'error' ? 'Error' : item.level === 'warning' ? 'Warning' : 'Note';
        out.push(quote(`**${label}:** ${item.text.trim()}`), '');
        if (item.details?.trim()) {
          out.push('<details>', '<summary>Summary used for compaction</summary>', '', item.details.trim(), '', '</details>', '');
        }
        break;
      }
    }
  }
  return `${out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}

/** Full-fidelity export: the visible transcript plus the conversation exactly as the model sees it. API keys are never included. */
export function renderChatJson(meta: ChatExportMeta, items: UiItem[], conversation: ConversationSnapshot): string {
  return `${JSON.stringify(
    {
      format: 'ai-code-buddy-chat',
      version: 1,
      title: meta.title,
      savedAt: meta.savedAt.toISOString(),
      server: { profile: meta.profileName, kind: meta.providerKind, baseUrl: meta.baseUrl },
      model: meta.model ?? null,
      contextWindow: { tokens: meta.contextWindow, source: meta.contextDescription },
      transcript: items,
      conversation: {
        originalTask: conversation.originalTask ?? null,
        summary: conversation.summary ?? null,
        messages: conversation.history,
      },
    },
    null,
    2,
  )}\n`;
}
