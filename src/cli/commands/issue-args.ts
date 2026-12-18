/** Parses the value of `--issue N`: a positive safe integer, or undefined. */
export function issueNumber(value: string | undefined): number | undefined {
  if (value === undefined || !/^[1-9]\d*$/.test(value)) return undefined;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : undefined;
}

export function isHelp(args: readonly string[]): boolean {
  return args.length === 1 && ["--help", "-h", "help"].includes(args[0]!);
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** `Issue #N: <message>`, without a second prefix when it already names the issue. */
export function issueMessage(n: number, message: string): string {
  const prefix = `Issue #${n}`;
  return message.startsWith(prefix) && !/^\d/.test(message.slice(prefix.length))
    ? message
    : `${prefix}: ${message}`;
}
