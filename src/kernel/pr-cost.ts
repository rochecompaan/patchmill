import type { Host } from "../host/types.ts";
import {
  readIssueCostReport,
  type CostRun,
  type IssueCostReport,
} from "./issue-cost.ts";
import { findPullRequest } from "./pull-request.ts";
import { renderRunCostReport } from "./run-cost-markdown.ts";

const START = "<!-- patchmill-run-cost:start -->";
const END = "<!-- patchmill-run-cost:end -->";

export function upsertRunCostSection(
  body: string,
  report: IssueCostReport,
): string {
  const section = [START, "", renderRunCostReport(report), "", END].join("\n");
  const starts = body.split(START).length - 1;
  const ends = body.split(END).length - 1;
  if (starts === 0 && ends === 0) {
    const separator =
      !body || body.endsWith("\n\n") ? "" : body.endsWith("\n") ? "\n" : "\n\n";
    return `${body}${separator}${section}`;
  }
  const start = body.indexOf(START);
  const end = body.indexOf(END);
  if (starts !== 1 || ends !== 1 || end < start)
    throw new Error("Malformed Patchmill run-cost markers");
  return `${body.slice(0, start)}${section}${body.slice(end + END.length)}`;
}

/** Only the marked cost section belongs to the kernel; the agent owns the PR. */
export async function publishIssueCost(options: {
  host: Host;
  branch: string;
  baseBranch: string;
  issueDir: string;
  current?: CostRun;
}): Promise<void> {
  const report = await readIssueCostReport(options.issueDir, options.current);
  if (!report) return;
  // Read again at publication time, rather than overwriting with collected facts.
  const pr = await findPullRequest(
    options.host,
    options.branch,
    options.baseBranch,
  );
  if (!pr) return;
  const next = upsertRunCostSection(pr.body, report);
  if (next !== pr.body)
    await options.host.updatePullRequestBody(pr.number, next);
}
