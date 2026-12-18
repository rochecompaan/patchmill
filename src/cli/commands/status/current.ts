import type { Issue } from "../../../host/types.ts";
import type { WorkflowStatus } from "../../../kernel/workflow-state.ts";
import type { CliOutput } from "../../main.ts";
import { readBlockers, type BlockerHost } from "./blockers.ts";
import type { formatter, StatusRow } from "./format.ts";

/** An issue with its current status, as the control plane or labels give it. */
export type CurrentIssue = Issue & {
  status: WorkflowStatus | "untriaged";
  statusSince?: string;
};

/**
 * Reads the live blockers of the candidates. A blocker's status comes from
 * `statusOf`, for the modes that know only the current status of an issue.
 */
export function currentBlockers(input: {
  host: BlockerHost;
  statusOf: (n: number) => Promise<CurrentIssue["status"]>;
  output: CliOutput;
}): (candidates: number[]) => Promise<Map<number, string>> {
  const { host, output } = input;
  return (candidates) =>
    readBlockers(
      candidates,
      host,
      async () => {
        const repository = await host.repository();
        return `${repository.owner}/${repository.repo}`;
      },
      async (n) => {
        const status = await input.statusOf(n);
        return status === "untriaged" ? undefined : status;
      },
      (message) => output.stderr(`Warning: ${message}`),
    );
}

/**
 * Prints the issues that have a status, grouped by status, with the blockers
 * of the open ready and in-progress issues. A missing `statusSince` prints no
 * date.
 */
export async function printCurrentList(input: {
  issues: CurrentIssue[];
  blockers: (candidates: number[]) => Promise<Map<number, string>>;
  format: ReturnType<typeof formatter>;
  output: CliOutput;
  empty: string;
}): Promise<void> {
  const rows: StatusRow[] = input.issues.flatMap((issue) =>
    issue.status === "untriaged"
      ? []
      : [
          {
            issue,
            change: { at: issue.statusSince ?? "", status: issue.status },
          },
        ],
  );
  const candidates = rows
    .filter(
      ({ issue, change }) =>
        issue.state === "open" &&
        (change.status === "ready" || change.status === "inProgress"),
    )
    .map(({ issue }) => issue.number);
  const blockers = await input.blockers(candidates);
  input.output.stdout("");
  for (const line of input.format.list(rows, blockers, input.empty))
    input.output.stdout(line);
}
