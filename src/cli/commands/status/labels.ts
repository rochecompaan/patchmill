import type {
  TrackedIssue,
  WorkflowState,
} from "../../../kernel/workflow-state.ts";
import type { CliOutput } from "../../main.ts";
import { readBlockers, type BlockerHost } from "./blockers.ts";
import type { formatter, StatusRow } from "./format.ts";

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
  const blockersFor = (candidates: number[]) =>
    readBlockers(
      candidates,
      host,
      async () => {
        const repository = await host.repository();
        return `${repository.owner}/${repository.repo}`;
      },
      async (n) => {
        const status = known.get(n) ?? (await workflow.issue(n)).status;
        return status === "untriaged" ? undefined : status;
      },
      (message) => output.stderr(`Warning: ${message}`),
    );
  if (input.issue !== undefined) {
    const issue = await workflow.issue(input.issue);
    const blockers = await blockersFor(
      issue.state === "open" ? [issue.number] : [],
    );
    for (const line of format.labelIssue(issue, blockers)) output.stdout(line);
    return 0;
  }
  const issues = await workflow.openIssues();
  for (const issue of issues) known.set(issue.number, issue.status);
  output.stdout("Read from issue labels.");
  const rows: StatusRow[] = issues.flatMap((issue) =>
    issue.status === "untriaged"
      ? []
      : [{ issue, change: { at: "", status: issue.status } }],
  );
  const candidates = rows
    .filter(
      ({ change }) =>
        change.status === "ready" || change.status === "inProgress",
    )
    .map(({ issue }) => issue.number);
  const blockers = await blockersFor(candidates);
  output.stdout("");
  for (const line of format.list(
    rows,
    blockers,
    "No open issues with a Patchmill status label.",
  ))
    output.stdout(line);
  return 0;
}
