import { visibleWidth } from "@earendil-works/pi-tui";
import { formatLiveness, type LivenessLine } from "./console.ts";

const CLEAR_LINE = "\x1b[K";
const DEFAULT_CADENCE_MS = 60_000;
const DEFAULT_COLUMNS = 80;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

type LineOwner = { settle: () => void };
/** The display whose in-place line is drawn now, if any. */
let owner: LineOwner | undefined;

/** Settle the drawn in-place liveness line, if any: keep its last text and
 * move to the next row. A line writer calls this first, so its line never
 * glues onto the in-place liveness line. */
export function settleLivenessLine(): void {
  const settle = owner;
  owner = undefined;
  settle?.settle();
}

/** Cut the line to the terminal width so a rewrite leaves no wrap behind. */
function fit(line: string, width: number): string {
  if (visibleWidth(line) <= width - 1) return line;
  let used = 0;
  let shortened = "";
  for (const { segment } of graphemes.segment(line)) {
    const columns = visibleWidth(segment);
    if (used + columns > width - 2) break;
    shortened += segment;
    used += columns;
  }
  return `${shortened.trimEnd()}…`;
}

export type LivenessDisplay = {
  /** Draw one beat. Never throws and never rejects: display only. */
  show(beat: LivenessLine): Promise<void>;
  /** True when the display rewrites in place and carries the phase prefix
   * itself, so a separate phase-start echo would duplicate it. */
  ownsPhasePrefix(): boolean;
  /** Settle the line: keep the last text and move to the next row, so the
   * next output line starts clean and the phase keeps its marker. */
  finish(): void;
};

/**
 * The liveness line of one unattended run. On a TTY it rewrites one line in
 * place and carries the phase prefix itself, so the phase-start echo is
 * skipped there; at the end of a phase the line settles and stays as that
 * phase's marker. Without a TTY it prints a liveness line at a bounded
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
  let printedAt: number | undefined;
  const safe = (text: string, out: (t: string) => void) => {
    try {
      out(text);
    } catch {
      /* Display only. */
    }
  };
  const width = () => options.columns?.() ?? DEFAULT_COLUMNS;
  let claimLine: LineOwner | undefined;
  if (rewrite) {
    const settle = () => {
      if (!drawn) return;
      drawn = false;
      if (owner === claimLine) owner = undefined;
      safe("\n", rewrite);
    };
    claimLine = { settle };
  }
  return {
    async show(beat) {
      const text = formatLiveness(beat);
      if (rewrite && claimLine) {
        drawn = true;
        owner = claimLine;
        safe(`\r${fit(text, width())}${CLEAR_LINE}`, rewrite);
        return;
      }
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
    finish() {
      claimLine?.settle();
    },
  };
}
