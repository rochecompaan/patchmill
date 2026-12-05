import {
  ControlPlaneError,
  type ControlPlaneClient,
} from "../../../control-plane/client.ts";
import type { IssueRecord } from "../../../control-plane/protocol.ts";
import type { CliOutput } from "../../main.ts";
import { readBlockers, type BlockerHost } from "./blockers.ts";
import type { formatter, StatusRow } from "./format.ts";

/** `patchmill status` in control-plane mode. Returns the exit code. */
export async function controlPlaneStatus(input: {
  client: ControlPlaneClient;
  host: BlockerHost;
  format: ReturnType<typeof formatter>;
  output: CliOutput;
  issue?: number;
  all: boolean;
}): Promise<number> {
  const { client, host, format, output } = input;
  const known = new Map<number, IssueRecord["status"]>();
  const blockersFor = (candidates: number[]) =>
    readBlockers(
      candidates,
      host,
      async () => {
        const repository = await host.repository();
        return `${repository.owner}/${repository.repo}`;
      },
      async (n) => {
        const status = known.get(n) ?? (await client.issue(n)).status;
        return status === "untriaged" ? undefined : status;
      },
      (message) => output.stderr(`Warning: ${message}`),
    );
  if (input.issue !== undefined) {
    const n = input.issue;
    let issue;
    try {
      issue = await client.issue(n);
    } catch (error) {
      if (error instanceof ControlPlaneError && error.kind === "not-found") {
        output.stderr(`Issue #${n} is not in the control plane's issue copy.`);
        return 1;
      }
      throw error;
    }
    const changes = await client.statusHistory(n);
    const blockers = await blockersFor(issue.state === "open" ? [n] : []);
    for (const line of format.issue(issue, changes, blockers))
      output.stdout(line);
    return 0;
  }
  const { issues, syncedAt } = await client.issues({
    state: input.all ? "all" : "open",
  });
  for (const issue of issues) known.set(issue.number, issue.status);
  output.stdout(syncedAt ? format.syncedUpTo(syncedAt) : "Not synced yet.");
  const rows: StatusRow[] = issues.flatMap((issue) =>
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
  const blockers = await blockersFor(candidates);
  output.stdout("");
  for (const line of format.list(
    rows,
    blockers,
    "No issues with a status in the control plane.",
  ))
    output.stdout(line);
  return 0;
}
