export type ControlPlaneLogEntry = {
  level: "info" | "warn" | "error";
  op:
    | "start"
    | "poll"
    | "sync"
    | "status"
    | "due"
    | "request"
    | "triage-lock"
    | "assign"
    | "complete"
    | "abandon"
    | "hand-back"
    | "pause"
    | "resume";
  [field: string]: string | number | boolean | undefined;
};
export type ControlPlaneLog = (entry: ControlPlaneLogEntry) => void;

/** Fields that can hold secrets or request content. They are never written. */
const DROPPED = new Set(["token", "authorization", "headers", "body"]);

/** Writes one JSON object per line, for example to standard error. */
export function createControlPlaneLog(
  write: (line: string) => void,
  now: () => Date,
): ControlPlaneLog {
  return (entry) => {
    const line: Record<string, string | number | boolean> = {
      time: now().toISOString(),
    };
    for (const [key, value] of Object.entries(entry)) {
      if (value === undefined || DROPPED.has(key.toLowerCase())) continue;
      line[key] = value;
    }
    write(`${JSON.stringify(line)}\n`);
  };
}
