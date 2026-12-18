import { loadConfig } from "../../../config/config.ts";
import { stateTrackingMode } from "../../../kernel/state-tracking-mode.ts";
import { stateDir, StateStore } from "../../../state/store.ts";
import { createHost } from "../../../host/factory.ts";
import { runCommand } from "../../../process/command.ts";
import { readBlockers, type BlockerHost } from "./blockers.ts";
import { checkStateRepository } from "../../../state/sync.ts";
import { connectControlPlane } from "../../../control-plane/client.ts";
import type { CommandRunner } from "../../../process/command.ts";
import { controlPlaneStatus } from "./control-plane.ts";
import { labelsStatus } from "./labels.ts";
import { setStatusMain } from "./set.ts";
import { createWorkflowState } from "../../../kernel/workflow-factory.ts";
import { errorText, issueMessage } from "../issue-args.ts";
import { formatter, type StatusRow } from "./format.ts";
import type { CliOutput } from "../../main.ts";

const HELP = `Usage: patchmill status [--all | --issue N]
       patchmill status set --issue N <status> [--summary TEXT]
Show the workflow status of issues in every state tracking mode: from issue labels, local state or the control plane. Blockers of ready and in-progress issues are read live from the issue tracker. Closed issues are hidden unless --all is passed; --all needs local or control-plane mode.
status set records a Status change. Run patchmill status set --help for its arguments.`;

export type StatusOptions = {
  repoRoot?: string;
  output?: CliOutput;
  host?: BlockerHost;
  color?: boolean;
  timeZone?: string;
  env?: NodeJS.ProcessEnv;
  runner?: CommandRunner;
  connectControlPlane?: typeof connectControlPlane;
  createWorkflowState?: typeof createWorkflowState;
};

export async function main(
  args: string[] = process.argv.slice(2),
  options: StatusOptions = {},
): Promise<number> {
  const output = options.output ?? {
    stdout: console.log,
    stderr: console.error,
  };
  if (args[0] === "set") return setStatusMain(args.slice(1), options);
  if (args.length === 1 && ["--help", "-h", "help"].includes(args[0]!)) {
    output.stdout(HELP);
    return 0;
  }
  const showAll = args.length === 1 && args[0] === "--all";
  const showIssue =
    args.length === 2 &&
    args[0] === "--issue" &&
    /^[1-9]\d*$/.test(args[1]!) &&
    Number.isSafeInteger(Number(args[1]));
  if (args.length !== 0 && !showAll && !showIssue) {
    output.stderr(
      "Use no arguments, --all, or --issue N with a positive integer issue number.",
    );
    output.stderr(HELP);
    return 1;
  }
  try {
    const repoRoot = options.repoRoot ?? process.cwd();
    const config = await loadConfig(repoRoot);
    const format = formatter(
      options.color ??
        (Boolean(process.stdout.isTTY) && !("NO_COLOR" in process.env)),
      options.timeZone,
    );
    const mode = stateTrackingMode(config).status;
    if (mode.kind === "labels") {
      const host = createHost(config, options.runner ?? runCommand, repoRoot);
      return await labelsStatus({
        workflow: (options.createWorkflowState ?? createWorkflowState)({
          config,
          host,
          repoRoot,
          now: () => new Date(),
          warn: (message) => output.stderr(`Warning: ${message}`),
          ...(options.env ? { env: options.env } : {}),
          ...(options.runner ? { runner: options.runner } : {}),
        }),
        host: options.host ?? host,
        format,
        output,
        ...(showIssue ? { issue: Number(args[1]) } : {}),
        all: showAll,
      });
    }
    if (mode.kind === "control-plane") {
      const host = options.host ?? createHost(config, runCommand, repoRoot);
      return await controlPlaneStatus({
        client: (options.connectControlPlane ?? connectControlPlane)({
          config,
          env: options.env ?? process.env,
          host,
          runner: options.runner ?? runCommand,
          repoRoot,
        }),
        host,
        format,
        output,
        ...(showIssue ? { issue: Number(args[1]) } : {}),
        all: showAll,
      });
    }
    const store = new StateStore(stateDir(repoRoot), (message) =>
      output.stderr(`Warning: ${message}`),
    );
    const blockersFor = (candidates: number[]) => {
      const host = options.host ?? createHost(config, runCommand, repoRoot);
      return readBlockers(
        candidates,
        host,
        async () => (await checkStateRepository(host, store)).repository,
        async (n) => (await store.readStatus(n)).at(-1)?.status,
        (message) => output.stderr(`Warning: ${message}`),
      );
    };
    if (showIssue) {
      const n = Number(args[1]);
      const issue = await store.readIssue(n);
      if (!issue) {
        output.stderr(
          `Issue #${n} is not in local state. Run patchmill triage to sync it.`,
        );
        return 1;
      }
      const changes = await store.readStatus(n);
      const blockers = await blockersFor(issue.state === "open" ? [n] : []);
      for (const line of format.issue(issue, changes, blockers))
        output.stdout(line);
      return 0;
    }
    const cursor = await store.readCursor();
    output.stdout(
      cursor ? format.synced(cursor.syncedUpTo) : "Not synced yet.",
    );
    const { issues, damaged } = await store.listIssues();
    for (const n of damaged)
      output.stderr(`Warning: damaged issue copy ${store.issuePath(n)}`);
    const listed = issues.filter(
      (issue) => showAll || issue.state !== "closed",
    );
    const statuses = await Promise.all(
      listed.map(async (issue) => {
        // Buffer each issue's warnings so parallel reads retain listing order.
        const warnings: string[] = [];
        const reader = new StateStore(stateDir(repoRoot), (message) =>
          warnings.push(message),
        );
        try {
          const last = (await reader.readStatus(issue.number)).at(-1);
          return { issue, last, warnings };
        } catch (error) {
          return { issue, error, warnings };
        }
      }),
    );
    const rows: StatusRow[] = [];
    for (const entry of statuses) {
      for (const warning of entry.warnings)
        output.stderr(`Warning: ${warning}`);
      if ("error" in entry) throw entry.error;
      if (entry.last) rows.push({ issue: entry.issue, change: entry.last });
    }
    const candidates = rows
      .filter(
        ({ issue, change }) =>
          issue.state === "open" &&
          (change.status === "ready" || change.status === "inProgress"),
      )
      .map(({ issue }) => issue.number);
    const blockers = await blockersFor(candidates);
    output.stdout("");
    for (const line of format.list(rows, blockers)) output.stdout(line);
    return 0;
  } catch (error) {
    const message = errorText(error);
    output.stderr(showIssue ? issueMessage(Number(args[1]), message) : message);
    return 1;
  }
}
