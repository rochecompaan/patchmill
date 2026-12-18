import type { IssueCostReport } from "./issue-cost.ts";
import { costText, type PiUsage } from "./pi-cost.ts";

function escapeCell(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("\\", "\\\\")
    .replaceAll("|", "\\|")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replace(/[\r\n]+/gu, " ")
    .trim();
}

function row(
  phase: string,
  model: string,
  usage: PiUsage,
  total = false,
): string {
  const cells = [
    phase,
    model,
    usage.inputTokens.toLocaleString("en-US"),
    usage.outputTokens.toLocaleString("en-US"),
    costText(usage, 4) ?? "Unavailable",
  ];
  return `| ${cells.map((cell) => (total && cell ? `**${cell}**` : cell)).join(" | ")} |`;
}

/**
 * The run cost report as Markdown: the heading, the table and the note, with
 * no section markers and no trailing newline. The caller owns the markers.
 */
export function renderRunCostReport(report: IssueCostReport): string {
  return [
    "## Patchmill run cost",
    "",
    "| Phase | Model | Prompt tokens | Output tokens | Estimated cost (USD) |",
    "| ----- | ----- | ------------: | ------------: | -------------------: |",
    ...report.rows.map(({ phase, model, usage }) =>
      row(
        phase === "planning" ? "Planning" : "Implementation",
        escapeCell(model),
        usage,
      ),
    ),
    row("Total", "", report.total, true),
    "",
    "_Includes all retained local runs for this issue, including specification and planning PRs. Prompt tokens include uncached input, cache reads, and cache writes. Estimated cost uses Pi's recorded model pricing and includes parent and subagent sessions. Unpriced means that Pi recorded tokens at a zero price, for example for a subscription-billed model. A partial cost leaves out unpriced usage. Unavailable means that Pi recorded no cost for some usage._",
  ].join("\n");
}
