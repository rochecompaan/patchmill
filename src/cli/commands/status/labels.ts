import type {
  TrackedIssue,
  WorkflowState,
} from "../../../kernel/workflow-state.ts";
import type { CliOutput } from "../../main.ts";
import type { BlockerHost } from "./blockers.ts";
import { currentBlockers, currentRows, printStatusList } from "./current.ts";
import type { formatter } from "./format.ts";

export const LABELS_ALL_REFUSED =
  'patchmill status --all requires workflow.stateTracking "local" or "control-plane". Labels mode reads only open issues.';

/** `patchmill status` in labels mode. Returns the exit code. */
export async function labelsStatus(input: {
  workflow: WorkflowState;
  host: BlockerHost;
  format: ReturnType<typeof formatter>;
  output: CliOutput;
  issue?: number;
  all: boolean;
}): Promise<number> {
  const { workflow, host, format, output } = input;
  if (input.all) {
    output.stderr(LABELS_ALL_REFUSED);
    return 1;
  }
  const known = new Map<number, TrackedIssue["status"]>();
  const blockers = currentBlockers({
    host,
    statusOf: async (n) => known.get(n) ?? (await workflow.issue(n)).status,
    output,
  });
  if (input.issue !== undefined) {
    const issue = await workflow.issue(input.issue);
    const found = await blockers(issue.state === "open" ? [issue.number] : []);
    for (const line of format.labelIssue(issue, found)) output.stdout(line);
    return 0;
  }
  const issues = await workflow.openIssues();
  for (const issue of issues) known.set(issue.number, issue.status);
  output.stdout("Read from issue labels.");
  // Labels keep no time of change, so the rows have no date.
  await printStatusList({
    rows: currentRows(issues),
    blockers,
    format,
    output,
    empty: "No open issues with a Patchmill status label.",
  });
  return 0;
}
