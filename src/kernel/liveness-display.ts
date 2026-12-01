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
  /** Erase the drawn line: before another progress line is written, and
   * when the phase ends. */
  clear(): void;
};

/**
 * The liveness line of one unattended run. On a TTY it is a transient row
 * under the printed phase line, rewritten in place without the phase prefix;
 * progress lines and the end of the phase erase it. Without a TTY it prints
 * a liveness line, with the prefix, at a bounded cadence. A failing write never propagates — the footer rule applies:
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
        const text = fit(
          formatLiveness(beat, { width: columns, phase: false }),
          columns,
        );
        drawn = true;
        owner = claimLine;
        safe(`\r${text}${CLEAR_LINE}`, rewrite);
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
    clear() {
      claimLine?.clear();
    },
  };
}
