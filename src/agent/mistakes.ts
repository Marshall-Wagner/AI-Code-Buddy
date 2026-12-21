/**
 * Detects when the Act model keeps making mistakes (malformed tool calls, typos in paths, edits that do not
 * match the file, shell syntax errors, loops), so a fallback model can take over.
 * Ordinary failures that are part of the work (a failing test, a non-zero exit code) are not mistakes.
 */

export type MistakeKind =
  | 'invalid-arguments'
  | 'unknown-tool'
  | 'edit-mismatch'
  | 'path-typo'
  | 'command-error'
  | 'repeated-call'
  | 'new-problems'
  | 'path-damage';

const LABELS: Record<MistakeKind, string> = {
  'invalid-arguments': 'malformed tool arguments',
  'unknown-tool': 'called a tool that does not exist',
  'edit-mismatch': "edit text that does not match the file",
  'path-typo': 'path that does not exist',
  'command-error': 'command or shell syntax error',
  'repeated-call': 'repeated the same failing action',
  'new-problems': 'edit introduced new errors in the code',
  'path-damage': 'damaged the Windows PATH',
};

export interface ToolObservation {
  name: string;
  /** Raw JSON arguments (used to spot repeated calls). */
  args: string;
  output: string;
  rejected?: boolean;
  /** New errors VS Code reported after an edit. */
  newProblems?: number;
  /** Set when the PATH guard found damage. */
  pathDamage?: string;
  /** The loop guard saw this exact call give this exact result several times. */
  repeated?: boolean;
}

const COMMAND_MISTAKE =
  /is not recognized as (?:an internal or external command|the name of a cmdlet)|CommandNotFoundException|ParserError|is not a valid statement separator|Unexpected token|syntax error|command not found|unrecognized (?:option|argument)|unknown option|No such file or directory|cannot find path/i;

/** Returns the kind of mistake a tool result shows, or undefined for success / legitimate failures. */
export function classifyToolOutcome(o: ToolObservation): MistakeKind | undefined {
  if (o.pathDamage) return 'path-damage';
  if (o.rejected) return undefined;
  const out = o.output;
  if (/^Error: the arguments for \S+ are not valid JSON/.test(out)) return 'invalid-arguments';
  if (/^Error: Unknown tool/.test(out)) return 'unknown-tool';
  if (/^Error: .*(?:old_text was not found|old_text matches \d+ places)/s.test(out)) return 'edit-mismatch';
  if (/^Error: .*(?:File not found|Folder not found|Not found:|ENOENT|no such file or directory)/is.test(out)) return 'path-typo';
  if (o.name === 'run_command') {
    if (/^Failed to start the command/.test(out)) return 'command-error';
    const exit = /^Exit code: (-?\d+)/.exec(out);
    if (exit && exit[1] !== '0' && COMMAND_MISTAKE.test(out)) return 'command-error';
  }
  if (o.newProblems && o.newProblems > 0) return 'new-problems';
  return undefined;
}

/** Counts consecutive mistakes in one turn and decides when to hand over to the fallback model. */
export class MistakeTracker {
  private consecutive = 0;
  private readonly recent: Array<{ kind: MistakeKind; detail: string }> = [];
  private lastFailedCall?: string;
  private urgent = false;

  constructor(private readonly threshold: number) {}

  /** Records one tool result; returns the mistake kind if it counted as one. */
  observe(o: ToolObservation): MistakeKind | undefined {
    let kind = classifyToolOutcome(o);
    const key = `${o.name}:${o.args.replace(/\s+/g, '')}`;
    if (kind && kind !== 'path-damage' && this.lastFailedCall === key) kind = 'repeated-call';
    // A successful call that only repeats itself is not progress either.
    if (!kind && o.repeated) kind = 'repeated-call';

    if (!kind) {
      // Real progress resets the streak; a legitimate failure (e.g. failing tests) neither counts nor resets.
      if (!/^Error:|^Exit code: (?!0\b)/.test(o.output)) this.consecutive = 0;
      this.lastFailedCall = undefined;
      return undefined;
    }
    this.consecutive += kind === 'repeated-call' ? 2 : 1;
    if (kind === 'path-damage') this.urgent = true;
    this.lastFailedCall = key;
    this.recent.push({ kind, detail: firstLine(o.pathDamage ?? o.output) });
    if (this.recent.length > 8) this.recent.shift();
    return kind;
  }

  get shouldFallBack(): boolean {
    return this.urgent || this.consecutive >= this.threshold;
  }

  /** Short description for the user. */
  summary(): string {
    const kinds = [...new Set(this.recent.map((r) => LABELS[r.kind]))];
    return kinds.join(', ');
  }

  /** Instructions for the fallback model. */
  recoveryPrompt(): string {
    const list = this.recent.map((r) => `- ${LABELS[r.kind]}: ${r.detail}`).join('\n');
    return `[Automatic recovery] A different model has been working on this task and kept making mistakes:\n${list}\n\nYou are taking over. Review the conversation, check the current state of the files (re-read them before editing), fix anything that went wrong, and then continue the task. Be careful with paths, tool arguments and shell syntax.${
      this.urgent ? ' The Windows PATH was restored to its previous value; do not modify the persistent PATH.' : ''
    }`;
  }
}

function firstLine(s: string): string {
  const line = s.replace(/^Error:\s*/, '').split('\n', 1)[0].trim();
  return line.length > 200 ? `${line.slice(0, 200)}…` : line;
}
