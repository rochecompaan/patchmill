import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readRows } from "./pi-usage-fixture.ts";

const FIXTURES = join(
  dirname(fileURLToPath(import.meta.url)),
  "fixtures",
  "pi-usage-subagents",
);

/** The run ID of the background child. */
export const BACKGROUND = "4c13c2ef-58ff-4411-8a21-998f88dfc06c";
/** The run IDs of the two foreground children. */
export const FOREGROUND = [
  "47c5af24-ac00-458a-9bff-d3c2a473d020",
  "cf9ae9f7-3de5-4484-b889-a95168bbe470",
] as const;

export type ChildEntry = {
  runId?: string;
  agent?: string;
  model?: string;
  usage: Record<string, unknown> & { cost: number };
  sessionFile?: string;
  transcriptPath?: string;
  artifactPaths?: { transcriptPath?: string };
};
export type UsageRow = {
  type: "usage";
  id: string;
  timestamp: string;
  provider: string;
  model: string;
  usage: Record<string, unknown> & { cost: { total: number } };
  note?: string;
};
export type ToolResultRow = {
  type: "message";
  id: string;
  timestamp: string;
  message: {
    role: string;
    toolName: string;
    usage?: unknown;
    details: {
      runId?: string;
      asyncId?: string;
      results: ChildEntry[];
      completions?: { runId: string; results: ChildEntry[] }[];
    };
  };
};

/** The rows of the background fixture, new for each call. */
export async function backgroundRows() {
  const [header, reply, launch, row, result] = await readRows(
    join(FIXTURES, "background", "session.jsonl"),
  );
  return {
    header: header as Record<string, unknown>,
    reply: reply as Record<string, unknown>,
    launch: launch as ToolResultRow,
    row: row as UsageRow,
    result: result as ToolResultRow,
  };
}

/** All rows of the foreground fixture. */
export function foregroundRows(): Promise<unknown[]> {
  return readRows(
    join(
      FIXTURES,
      "foreground",
      "2026-12-26T09-17-41-530Z_01a2b1a4-4119-7536-beb7-4ccb3e76aa67.jsonl",
    ),
  );
}

/** The one completion of a `subagent_wait` result. */
export function completionOf(result: ToolResultRow) {
  return result.message.details.completions![0]!;
}
