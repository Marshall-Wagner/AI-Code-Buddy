/** Slash commands typed in the chat input. Parsing and prompt templates only (no VS Code APIs). */

export interface SlashCommandInfo {
  name: string;
  args?: string;
  description: string;
}

export const SLASH_COMMANDS: SlashCommandInfo[] = [
  { name: 'help', description: 'List the available commands' },
  { name: 'new', description: 'Start a new task (clears the conversation)' },
  { name: 'compact', args: '[focus]', description: 'Compact the context now; optionally say what the summary should focus on' },
  { name: 'code-review', args: '[path] [focus]', description: 'Review your uncommitted git changes, or a file or folder (words after it: what to focus on)' },
  { name: 'explain', args: '[path]', description: 'Explain the selected code, the active file, or a given file' },
  { name: 'fix', args: '[path]', description: 'Fix the errors and warnings VS Code reports for the active or given file' },
  { name: 'save', args: '[file name]', description: 'Save this chat to the chat folder' },
  { name: 'notes', description: 'Open the session notes file (the agent re-reads it after every compaction)' },
  { name: 'rules', description: 'Show the loaded rules and skills (AGENTS.md, .clinerules, .ai-code-buddy/…) and reload them' },
  { name: 'plan', args: '[message]', description: 'Switch to Plan mode (read-only exploration and a plan); optionally send a message' },
  { name: 'act', args: '[message]', description: 'Switch to Act mode (edits files, runs commands); optionally send a message' },
  { name: 'mode', args: 'plan|act|chat', description: 'Switch between Plan, Act and Chat mode' },
  { name: 'settings', description: 'Open the connection settings' },
];

/**
 * "/name args" → { name, args }. Text like "/src/app.ts is broken" is not a command (the name must be
 * followed by whitespace or the end of the input).
 */
export function parseSlashCommand(text: string): { name: string; args: string } | undefined {
  const m = /^\/([a-z][\w-]*)(?:\s+([\s\S]*))?$/i.exec(text.trim());
  return m ? { name: m[1].toLowerCase(), args: (m[2] ?? '').trim() } : undefined;
}

export function slashHelpText(): string {
  const width = Math.max(...SLASH_COMMANDS.map((c) => `/${c.name}${c.args ? ` ${c.args}` : ''}`.length));
  return [
    'Commands:',
    ...SLASH_COMMANDS.map((c) => `${`/${c.name}${c.args ? ` ${c.args}` : ''}`.padEnd(width + 2)}${c.description}`),
  ].join('\n');
}

/** A code fence longer than any backtick run in the content. */
export function fence(content: string, lang = ''): string {
  const longest = Math.max(0, ...(content.match(/`+/g) ?? []).map((m) => m.length));
  const ticks = '`'.repeat(Math.max(3, longest + 1));
  return `${ticks}${lang}\n${content.replace(/\s+$/, '')}\n${ticks}`;
}

const REVIEW_GUIDE = `Act as a senior engineer doing a thorough code review. Look for bugs and incorrect logic, unhandled edge cases and errors, security problems, performance issues, race conditions, and code that is hard to understand or maintain.

Report each finding with: severity (critical / major / minor / nit), file and line, what is wrong and why it matters, and a concrete fix (a short code snippet when helpful). List the most severe findings first. Do not pad the review: if the code looks good, say so briefly. Do not modify any files unless I ask you to.`;

export interface CodeReviewInput {
  agentMode: boolean;
  /** Review uncommitted changes. */
  diff?: string;
  diffTruncated?: boolean;
  untracked?: string[];
  /** Review a file or folder instead. */
  target?: string;
  targetContent?: string;
  /** Extra instructions typed after the command. */
  focus?: string;
}

export function codeReviewPrompt(i: CodeReviewInput): string {
  const parts = [REVIEW_GUIDE];
  if (i.focus) parts.push(`Pay special attention to: ${i.focus}`);
  if (i.target) {
    if (i.targetContent !== undefined) parts.push(`Review this file, \`${i.target}\`:\n\n${fence(i.targetContent)}`);
    else parts.push(`Review the code in \`${i.target}\`. Read the relevant files first (and related code if needed to judge correctness).`);
    return parts.join('\n\n');
  }
  if (i.diff) {
    parts.push(`Review my uncommitted changes (\`git diff HEAD\`)${i.diffTruncated ? ' (the diff was truncated to fit the context window)' : ''}:\n\n${fence(i.diff, 'diff')}`);
  }
  if (i.untracked?.length) {
    const list = i.untracked.slice(0, 50).map((f) => `- ${f}`).join('\n');
    parts.push(
      i.agentMode
        ? `New files that are not in the diff yet (read the ones that matter):\n${list}`
        : `New untracked files (not shown):\n${list}`,
    );
  }
  if (i.agentMode) parts.push('Read surrounding code when you need more context to judge a change.');
  return parts.join('\n\n');
}

export interface ExplainInput {
  file: string;
  code?: string;
  language?: string;
  startLine?: number;
  endLine?: number;
  extra?: string;
}

export function explainPrompt(i: ExplainInput): string {
  const where =
    i.startLine !== undefined ? `\`${i.file}\` (lines ${i.startLine}-${i.endLine ?? i.startLine})` : `\`${i.file}\``;
  const ask =
    'Explain what it does and how it works, step by step where useful. Point out anything non-obvious, surprising or risky. Keep it concise.';
  const extra = i.extra ? `\n\n${i.extra}` : '';
  if (i.code === undefined) return `Read ${where} and explain it. ${ask}${extra}`;
  return `Explain this code from ${where}:\n\n${fence(i.code, i.language ?? '')}\n\n${ask}${extra}`;
}

export interface Problem {
  line: number;
  column: number;
  severity: 'error' | 'warning';
  message: string;
  source?: string;
  code?: string;
}

export function fixPrompt(file: string, problems: Problem[], agentMode: boolean): string {
  const list = problems
    .map((p) => `- line ${p.line}:${p.column} [${p.severity}] ${p.message}${p.source || p.code ? ` (${[p.source, p.code].filter(Boolean).join(' ')})` : ''}`)
    .join('\n');
  const how = agentMode
    ? 'Read the file, fix the root causes with minimal, focused edits (replace_in_file), and then summarize what you changed. Do not change unrelated code.'
    : 'Explain the cause of each problem and show the corrected code.';
  return `VS Code reports these problems in \`${file}\`:\n${list}\n\n${how}`;
}
