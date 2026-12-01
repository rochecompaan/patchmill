import { clearLivenessLine } from "../kernel/liveness-display.ts";

/** Where a command writes its output. */
export type CliOutput = {
  stdout: (line: string) => void;
  stderr: (line: string) => void;
  /** Raw stderr write for the in-place liveness line; a TTY only. */
  stderrRaw?: (text: string) => void;
  /** The terminal width of the stderr stream. */
  stderrColumns?: () => number;
};

type RawStream = {
  write(text: string, done?: (error?: Error | null) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
};

/**
 * A raw writer for the in-place liveness line. A terminal that goes away
 * reports the failure after write() returns, as an error event; that must
 * not end the process. After the first failure it stops writing.
 */
export function rawStreamWriter(stream: RawStream): (text: string) => void {
  let broken = false;
  let listening = false;
  const fail = () => {
    broken = true;
  };
  return (text) => {
    if (broken) return;
    if (!listening) {
      listening = true;
      stream.on("error", fail);
    }
    try {
      stream.write(text, (error) => {
        if (error) fail();
      });
    } catch {
      fail();
    }
  };
}

export const DEFAULT_OUTPUT: CliOutput = {
  stdout: (line) => {
    // A printed line never glues onto the in-place liveness line.
    clearLivenessLine();
    console.log(line);
  },
  stderr: (line) => {
    // A stderr line never glues onto the in-place liveness line.
    clearLivenessLine();
    console.error(line);
  },
  ...(process.stderr.isTTY
    ? {
        stderrRaw: rawStreamWriter(process.stderr),
        stderrColumns: () => process.stderr.columns || 80,
      }
    : {}),
};
