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

/** The rows of the issues that have a status; no `statusSince` gives no date. */
export function currentRows(issues: CurrentIssue[]): StatusRow[] {
  return issues.flatMap((issue) =>
    issue.status === "untriaged"
      ? []
      : [
          {
            issue,
            status: issue.status,
            ...(issue.statusSince ? { at: issue.statusSince } : {}),
          },
        ],
  );
}

/**
 * Prints the rows grouped by status, with the live blockers of the open ready
 * and in-progress issues. Every state tracking mode lists through here.
 */
export async function printStatusList(input: {
  rows: StatusRow[];
  blockers: (candidates: number[]) => Promise<Map<number, string>>;
  format: ReturnType<typeof formatter>;
  output: CliOutput;
  empty?: string;
}): Promise<void> {
  const candidates = input.rows
    .filter(
      ({ issue, status }) =>
        issue.state === "open" &&
        (status === "ready" || status === "inProgress"),
    )
    .map(({ issue }) => issue.number);
  const blockers = await input.blockers(candidates);
  input.output.stdout("");
  for (const line of input.format.list(input.rows, blockers, input.empty))
    input.output.stdout(line);
}
