import { truncateToWidth } from "@earendil-works/pi-tui";
import { formatLiveness, type LivenessLine } from "./console.ts";
import { normalizeWidth } from "./terminal-layout.ts";

const CLEAR_LINE = "\x1b[K";
const DEFAULT_CADENCE_MS = 60_000;
const DEFAULT_COLUMNS = 80;

type LineOwner = { clear: () => void };
/** The display whose in-place line is drawn now, if any. */
let owner: LineOwner | undefined;

/** Erase the drawn in-place liveness line, if any. A line writer calls this
 * first, so its line never glues onto the liveness line and no stale beat
 * stays behind in the scrollback. The next beat redraws the line. */
export function clearLivenessLine(): void {
  const drawn = owner;
  owner = undefined;
  drawn?.clear();
}

/** Cut the line to the terminal width so a rewrite leaves no wrap behind. */
function fit(line: string, width: number): string {
  return truncateToWidth(line, width, "…");
}

export type LivenessDisplay = {
  /** Draw one beat. Never throws and never rejects: display only. */
  show(beat: LivenessLine): Promise<void>;
  /** True when the display rewrites in place and carries the phase prefix
   * itself, so a separate phase-start echo would duplicate it. */
  ownsPhasePrefix(): boolean;
  /** Erase the drawn line before another progress line is written. */
  clear(): void;
  /** End the phase: leave its last beat as the phase marker and move to the
   * next row, even when a progress line erased it last. */
  finish(): void;
};

/**
 * The liveness line of one unattended run. On a TTY it rewrites one line in
 * place and carries the phase prefix itself, so the phase-start echo is
 * skipped there. Other progress lines erase it first; at the end of a phase
 * its last beat stays as that phase's one marker. Without a TTY it prints a liveness line at a bounded
 * cadence. A failing write never propagates — the footer rule applies:
 * display only.
 */
export function createLivenessDisplay(options: {
  /** Full-line writer; adds its own newline. May write asynchronously. */
  write: (line: string) => void | Promise<void>;
  /** Raw writer for in-place rewrites; present only on a TTY. */
  rewrite?: (text: string) => void;
  /** The terminal width of the rewrite stream. */
  columns?: () => number;
  /** The cadence of liveness lines without a TTY. */
  cadenceMs?: number;
  now?: () => number;
}): LivenessDisplay {
  const { write, rewrite } = options;
  const cadenceMs = options.cadenceMs ?? DEFAULT_CADENCE_MS;
  const now = options.now ?? (() => Date.now());
  let drawn = false;
  /** The last beat of this phase, as drawn; cleared when the phase ends. */
  let last: string | undefined;
  let printedAt: number | undefined;
  const safe = (text: string, out: (t: string) => void) => {
    try {
      out(text);
    } catch {
      /* Display only. */
    }
  };
  // A pty opened without a window size reports 0 columns.
  const width = () => normalizeWidth(options.columns?.() ?? DEFAULT_COLUMNS);
  let claimLine: LineOwner | undefined;
  if (rewrite) {
    const clear = () => {
      if (!drawn) return;
      drawn = false;
      if (owner === claimLine) owner = undefined;
      safe(`\r${CLEAR_LINE}`, rewrite);
    };
    claimLine = { clear };
  }
  return {
    async show(beat) {
      if (rewrite && claimLine) {
        // One column stays free, so the cursor never wraps to a new row.
        const columns = Math.max(1, width() - 1);
        last = fit(formatLiveness(beat, columns), columns);
        drawn = true;
        owner = claimLine;
        safe(`\r${last}${CLEAR_LINE}`, rewrite);
        return;
      }
      const text = formatLiveness(beat);
      const at = now();
      if (printedAt !== undefined && at - printedAt < cadenceMs) return;
      printedAt = at;
      try {
        await write(text);
      } catch {
        /* Display only. */
      }
    },
    ownsPhasePrefix() {
      return claimLine !== undefined;
    },
    clear() {
      claimLine?.clear();
    },
    finish() {
      if (!rewrite || last === undefined) return;
      const marker = drawn ? "\n" : `\r${last}${CLEAR_LINE}\n`;
      drawn = false;
      last = undefined;
      if (owner === claimLine) owner = undefined;
      safe(marker, rewrite);
    },
  };
}
