import fs from "node:fs/promises";
import { join } from "node:path";
import type { SessionManager } from "@earendil-works/pi-coding-agent";
import type { PhaseRun } from "../kernel/launch.ts";
import { LEDGER_ONLY } from "../kernel/pi-usage-records.ts";

export type ConsoleSession = Pick<SessionManager, "getEntries">;

/** Retain only launch-local conversational evidence, preserving Pi usage and IDs. */
export async function recordPlanningUsage(
  session: ConsoleSession | undefined,
  sessionDir: string,
  plan: () => Promise<PhaseRun>,
  options: { prompt?: string; warn?: (message: string) => void } = {},
): Promise<PhaseRun> {
  const start = session?.getEntries().length ?? 0;
  const run = await plan();
  const all = session?.getEntries() ?? [];
  const entries = all
    .slice(start)
    .filter(
      (entry) =>
        (entry.type === "message" &&
          ["user", "assistant", "toolResult"].includes(entry.message.role)) ||
        entry.type === "model_change" ||
        isSummaryUsage(entry),
    );
  // A summary row takes its model from the model in use before it.
  const context = modelContext(all.slice(0, start));
  const records: unknown[] = entries.map((entry) => {
    if (isSummaryUsage(entry)) return summaryUsage(entry);
    if (entry.type === "model_change") return modelContext([entry]);
    if (entry.type !== "message" || !("content" in entry.message)) return entry;
    const content = entry.message.content;
    const text =
      typeof content === "string"
        ? content
        : content
            .filter((block) => block.type === "text")
            .map((block) => block.text)
            .join("\n");
    return {
      ...entry,
      ...(entry.message.role === "user" &&
      options.prompt !== undefined &&
      text === options.prompt
        ? { patchmillPrompt: true }
        : {}),
      message: {
        ...entry.message,
        content:
          typeof content === "string"
            ? content
            : content.filter(
                (block) => block.type === "text" || block.type === "toolCall",
              ),
      },
    };
  });
  if (context && entries.some(isSummaryUsage)) records.unshift(context);
  if (
    !entries.some(
      (entry) => entry.type === "message" && entry.message.role === "assistant",
    )
  )
    records.push({
      type: "usage",
      model: "No reply",
      usage: { input: 0, output: 0, cost: { total: 0 } },
    });
  try {
    await fs.mkdir(sessionDir, { recursive: true });
    await fs.writeFile(
      join(sessionDir, "console-planning.jsonl"),
      records.map((entry) => JSON.stringify(entry)).join("\n") + "\n",
    );
  } catch {
    try {
      (options.warn ?? console.warn)(
        "Could not retain optional planning transcript.",
      );
    } catch {
      /* Keep the accepted phase result. */
    }
  }
  return run;
}

type Entry = ReturnType<SessionManager["getEntries"]>[number];

/** A compaction or branch summary whose model call recorded usage. */
function isSummaryUsage(entry: Entry): boolean {
  return (
    (entry.type === "compaction" || entry.type === "branch_summary") &&
    "usage" in entry &&
    entry.usage !== undefined
  );
}

/** The usage row of a summary entry, without the summary text. */
function summaryUsage(entry: Entry): unknown {
  return {
    type: entry.type,
    id: entry.id,
    parentId: entry.parentId,
    timestamp: entry.timestamp,
    // Only the ledger reads this row; the legacy cost reports skip it.
    [LEDGER_ONLY]: true,
    usage: (entry as { usage?: unknown }).usage,
  };
}

/** The last model in use among `entries`, as a `model_change` row. */
function modelContext(entries: Entry[]): unknown {
  for (const entry of [...entries].reverse()) {
    if (entry.type === "model_change")
      return {
        type: "model_change",
        id: entry.id,
        timestamp: entry.timestamp,
        provider: entry.provider,
        modelId: entry.modelId,
      };
    if (entry.type === "message" && entry.message.role === "assistant")
      return {
        type: "model_change",
        id: entry.id,
        timestamp: entry.timestamp,
        provider: entry.message.provider,
        modelId: entry.message.model,
      };
  }
  return undefined;
}
