import { loadConfig } from "../../../config/config.ts";
import { createHost } from "../../../host/factory.ts";
import { createWorkflowState } from "../../../kernel/workflow-factory.ts";
import {
  WORKFLOW_STATUSES,
  WORKFLOW_STATUS_TITLES,
  type TrackedIssue,
  type WorkflowStatus,
} from "../../../kernel/workflow-state.ts";
import { runCommand } from "../../../process/command.ts";
import { DEFAULT_OUTPUT } from "../../output.ts";
import { errorText, isHelp, issueMessage, issueNumber } from "../issue-args.ts";
import type { StatusOptions } from "./main.ts";

export const SET_HELP = `Usage: patchmill status set --issue N <status> [--summary TEXT | --summary=TEXT]
Record a Status change for an issue through the workflow state of the configured state tracking mode.
<status> is one of: ${WORKFLOW_STATUSES.join(", ")}.
Use --summary=TEXT for a summary that starts with -. In labels mode, the summary is also posted as a kernel comment.
The command does not check the transition and does not take the issue lock.`;

type Parsed = { issue: number; status: WorkflowStatus; summary?: string };

function parse(args: string[]): Parsed | string {
  let issue: number | undefined;
  let status: WorkflowStatus | undefined;
  let summary: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--issue") {
      if (issue !== undefined) return "Use --issue once.";
      issue = issueNumber(args[++i]);
      if (issue === undefined)
        return "Use --issue N with a positive integer issue number.";
    } else if (arg === "--summary" || arg.startsWith("--summary=")) {
      if (summary !== undefined) return "Use --summary once.";
      const literal = arg.startsWith("--summary=");
      summary = literal ? arg.slice("--summary=".length) : args[++i];
      if (summary === undefined || !summary.trim())
        return "Use --summary TEXT with a text that is not empty.";
      // A missing value must not swallow the next option as the summary.
      if (!literal && summary.startsWith("-"))
        return "Use --summary=TEXT for a summary that starts with -.";
    } else if (arg.startsWith("-")) {
      return `Unexpected argument: ${arg}`;
    } else if (status !== undefined) {
      return `Use one status. Unexpected argument: ${arg}`;
    } else if ((WORKFLOW_STATUSES as readonly string[]).includes(arg)) {
      status = arg as WorkflowStatus;
    } else {
      return `Unknown status: ${arg}. Use one of: ${WORKFLOW_STATUSES.join(", ")}.`;
    }
  }
  if (issue === undefined) return "Missing --issue N.";
  if (status === undefined)
    return `Missing status. Use one of: ${WORKFLOW_STATUSES.join(", ")}.`;
  return { issue, status, ...(summary !== undefined ? { summary } : {}) };
}

const title = (status: TrackedIssue["status"]) =>
  status === "untriaged" ? "Untriaged" : WORKFLOW_STATUS_TITLES[status];

/** Issues and pull requests share numbers; a status goes to issues only. */
function isIssueUrl(url: string, n: number): boolean {
  try {
    return new URL(url).pathname.endsWith(`/issues/${n}`);
  } catch {
    return false;
  }
}

/** `patchmill status set`. Returns the exit code. */
export async function setStatusMain(
  args: string[],
  options: StatusOptions = {},
): Promise<number> {
  const output = options.output ?? DEFAULT_OUTPUT;
  if (isHelp(args)) {
    output.stdout(SET_HELP);
    return 0;
  }
  const parsed = parse(args);
  if (typeof parsed === "string") {
    output.stderr(parsed);
    output.stderr(SET_HELP);
    return 1;
  }
  const n = parsed.issue;
  try {
    const repoRoot = options.repoRoot ?? process.cwd();
    const config = await loadConfig(repoRoot);
    const runner = options.runner ?? runCommand;
    const workflow = (options.createWorkflowState ?? createWorkflowState)({
      config,
      host: createHost(config, runner, repoRoot),
      repoRoot,
      now: () => new Date(),
      warn: (message) => output.stderr(`Warning: ${message}`),
      runner,
      ...(options.env ? { env: options.env } : {}),
    });
    let issue: TrackedIssue;
    try {
      issue = await workflow.issue(n);
    } catch (error) {
      output.stderr(`Issue #${n}: status not recorded: ${errorText(error)}`);
      return 1;
    }
    if (!isIssueUrl(issue.url, n)) {
      output.stderr(
        `Issue #${n}: status not recorded: #${n} is not an issue (${issue.url}).`,
      );
      return 1;
    }
    let warnings: string[];
    try {
      warnings = await workflow.setStatus(n, {
        status: parsed.status,
        ...(parsed.summary !== undefined ? { summary: parsed.summary } : {}),
      });
    } catch (error) {
      output.stderr(
        `Issue #${n}: status change not confirmed: ${errorText(error)}`,
      );
      return 1;
    }
    output.stdout(
      `Issue #${n}: ${title(issue.status)} -> ${title(parsed.status)}.`,
    );
    for (const warning of warnings) output.stderr(`Warning: ${warning}`);
    return 0;
  } catch (error) {
    output.stderr(issueMessage(n, errorText(error)));
    return 1;
  }
}
