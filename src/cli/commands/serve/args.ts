import { isIP } from "node:net";
import { parseDuration } from "../../../control-plane/issue-download.ts";
import {
  parsePublicOrigin,
  type PublicOrigin,
} from "../../../web/request-policy.ts";

export type ServeFlags = {
  host: string;
  port: number;
  sample: boolean;
  publicOrigin?: PublicOrigin;
  apiHost?: string;
  apiPort?: number;
  db?: string;
  pollIntervalMs?: number;
  maxAssignmentsPerRunner?: number;
};

/** The flags that only control-plane mode accepts. */
export const CONTROL_PLANE_FLAGS = [
  "--api-host",
  "--api-port",
  "--db",
  "--poll-interval",
  "--max-assignments-per-runner",
] as const;
const FLAGS = [
  "--host",
  "--port",
  "--sample",
  "--public-origin",
  ...CONTROL_PLANE_FLAGS,
];
const USAGE =
  "Use --sample, --host HOST, --port PORT, --public-origin URL, --api-host HOST, --api-port PORT, --db PATH, --poll-interval DURATION, and --max-assignments-per-runner N.";

function port(value: string): number {
  if (!/^[1-9]\d*$/.test(value) || Number(value) > 65535)
    throw Error("Port must be an integer from 1 to 65535.");
  return Number(value);
}

function capacity(value: string): number {
  if (!/^[1-9]\d*$/.test(value) || Number(value) > 100)
    throw Error(
      "--max-assignments-per-runner must be a whole number from 1 to 100.",
    );
  return Number(value);
}

function host(value: string): string {
  if (
    !value ||
    (!isIP(value) && !/^[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?$/.test(value))
  )
    throw Error("Host must be an IP address or hostname, not a URL.");
  return value;
}

export function parseServeArgs(args: readonly string[]): ServeFlags | "help" {
  if (args.length === 1 && ["--help", "-h", "help"].includes(args[0]!))
    return "help";
  const flags: ServeFlags = { host: "127.0.0.1", port: 4280, sample: false };
  const seen = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]!;
    if (!FLAGS.includes(flag) || seen.has(flag)) throw Error(USAGE);
    seen.add(flag);
    if (flag === "--sample") {
      flags.sample = true;
      continue;
    }
    const value = args[++i];
    if (value === undefined) throw Error(USAGE);
    if (flag === "--port") flags.port = port(value);
    else if (flag === "--host") flags.host = host(value);
    else if (flag === "--public-origin")
      flags.publicOrigin = parsePublicOrigin(value, "--public-origin");
    else if (flag === "--api-port") flags.apiPort = port(value);
    else if (flag === "--api-host") flags.apiHost = host(value);
    else if (flag === "--max-assignments-per-runner")
      flags.maxAssignmentsPerRunner = capacity(value);
    else if (flag === "--poll-interval")
      flags.pollIntervalMs = parseDuration(value);
    else {
      if (!value.trim()) throw Error("--db needs a file path.");
      flags.db = value;
    }
  }
  return flags;
}
