import { visibleWidth } from "@earendil-works/pi-tui";
import { formatLiveness, type LivenessLine } from "./console.ts";

const CLEAR_LINE = "\x1b[K";
const DEFAULT_CADENCE_MS = 60_000;
const DEFAULT_COLUMNS = 80;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export type LivenessDisplay = {
  /** Draw one beat. Never throws and never rejects: display only. */
  show(beat: LivenessLine): Promise<void>;
  /** Erase the in-place line so the next output starts clean. */
  finish(): void;
};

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

/**
 * The liveness line of one unattended run. On a TTY it rewrites one line in
 * place; without one it prints a liveness line at a bounded cadence. A
 * failing write never propagates — the footer rule applies: display only.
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
  return {
    async show(beat) {
      const line = formatLiveness(beat);
      if (rewrite) {
        drawn = true;
        safe(`\r${fit(line, width())}${CLEAR_LINE}`, rewrite);
        return;
      }
      const at = now();
      if (printedAt !== undefined && at - printedAt < cadenceMs) return;
      printedAt = at;
      try {
        await write(line);
      } catch {
        /* Display only. */
      }
    },
    finish() {
      if (rewrite && drawn) {
        drawn = false;
        safe(`\r${CLEAR_LINE}`, rewrite);
      }
    },
  };
}
