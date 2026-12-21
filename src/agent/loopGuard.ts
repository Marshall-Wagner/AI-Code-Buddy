import { createHash } from 'crypto';

/**
 * Notices when the model goes round in circles: the same tool call with the same result, again and again
 * (for example two commands alternating for dozens of steps). Such calls succeed, so the mistake tracker
 * does not count them, and the step limit may be off; this guard is what stops the loop.
 *
 * Only identical results count, so running the tests again after an edit (a different result) is fine.
 * The agent resets the guard after compaction and when the user sends a message, since a repeat is
 * legitimate then (the earlier result is gone from the context, or the user asked for it).
 */

/** How many recent tool calls are compared. */
export const LOOP_WINDOW = 30;
/** The task pauses when one call has given the same result this many times within the window. */
export const LOOP_PAUSE_AT = 4;

export interface LoopVerdict {
  /** How many times this call gave this result within the window (2 or more). */
  times: number;
  /** Tool calls since the previous identical one. */
  since: number;
  /** Said to the model after the result. */
  note: string;
  /** Counts as a mistake (towards switching to the fallback model). */
  mistake: boolean;
  /** Stop the turn and let the user decide. */
  pause: boolean;
}

export class LoopGuard {
  private recent: string[] = [];

  /** Records one tool result; returns a verdict when it repeats an earlier one. */
  observe(name: string, args: string, output: string): LoopVerdict | undefined {
    const sig = signature(name, args, output);
    const previous = this.recent.lastIndexOf(sig);
    // 1 = the call just before this one.
    const since = this.recent.length - previous;
    this.recent.push(sig);
    if (this.recent.length > LOOP_WINDOW) this.recent.shift();
    if (previous < 0) return undefined;
    const times = this.recent.filter((s) => s === sig).length;
    const ago = since === 1 ? 'just before this' : `${since} tool calls ago`;
    if (times >= LOOP_PAUSE_AT) {
      return {
        times,
        since,
        mistake: true,
        pause: true,
        note: `Stopped: you have made this exact ${name} call ${times} times with the same result, so the task was paused for the user.`,
      };
    }
    if (times === 3) {
      return {
        times,
        since,
        mistake: true,
        pause: false,
        note:
          `Warning: this is the 3rd time you made this exact ${name} call, and the result is the same every time. You are going round in circles. ` +
          'Do not call it again: use the results you already have and change your approach, or stop and explain to the user what is blocking you.',
      };
    }
    return {
      times,
      since,
      mistake: false,
      pause: false,
      note:
        `Note: you already made this exact ${name} call (${ago}) and got the same result, which is still above. ` +
        'Running it again will not tell you anything new: use that result, try something different, or tell the user what is blocking you.',
    };
  }

  reset(): void {
    this.recent = [];
  }
}

/** The call (with its arguments in a canonical form) and its result, as a short hash. */
function signature(name: string, args: string, output: string): string {
  return createHash('sha256').update(name).update('\u0000').update(canonicalArgs(args)).update('\u0000').update(output.trim()).digest('base64');
}

/** The same arguments in any key order or spacing give the same text. */
export function canonicalArgs(args: string): string {
  try {
    return JSON.stringify(sortKeys(JSON.parse(args || '{}')));
  } catch {
    return args.replace(/\s+/g, ' ').trim();
  }
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as Record<string, unknown>).sort()) out[k] = sortKeys((v as Record<string, unknown>)[k]);
    return out;
  }
  return v;
}
