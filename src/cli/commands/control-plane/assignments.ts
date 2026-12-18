import type { ControlPlaneClient } from "../../../control-plane/client.ts";
import type { AssignmentRow } from "../../../control-plane/protocol.ts";

export const USAGE = `Usage: patchmill control-plane list
       patchmill control-plane abandon --assignment <id> --reason <text>
       patchmill control-plane pause --assignment <id>
       patchmill control-plane resume --assignment <id>
       patchmill control-plane triage release --reason <text>`;

export type ControlPlaneCommand =
  | { kind: "list" }
  | { kind: "abandon"; assignment: string; reason: string }
  | { kind: "pause" | "resume"; assignment: string }
  | { kind: "triage-release"; reason: string };

export type CommandClient = Pick<
  ControlPlaneClient,
  | "forceReleaseTriageLock"
  | "assignments"
  | "abandonAssignment"
  | "pauseAssignment"
  | "resumeAssignment"
>;

/** Reads `--name value` pairs; each flag once, each from `allowed`. */
function flags(
  args: string[],
  allowed: string[],
): Map<string, string> | { error: string } {
  const values = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i]!;
    const value = args[i + 1];
    if (!allowed.includes(flag) || values.has(flag) || value === undefined)
      return { error: USAGE };
    values.set(flag, value);
  }
  return values;
}

function reasonOf(values: Map<string, string>): string | { error: string } {
  const reason = values.get("--reason");
  if (reason === undefined) return { error: `Use --reason <text>.\n${USAGE}` };
  if (!reason.trim())
    return { error: `The --reason text must not be blank.\n${USAGE}` };
  return reason;
}

function assignmentOf(values: Map<string, string>): string | { error: string } {
  const id = values.get("--assignment");
  if (id === undefined || !id.trim())
    return { error: `Use --assignment <id>.\n${USAGE}` };
  return id;
}

/** The subcommand and its flags, or an error text. */
export function parseCommand(
  args: string[],
): ControlPlaneCommand | { error: string } {
  const [first, ...rest] = args;
  if (first === "list")
    return rest.length ? { error: USAGE } : { kind: "list" };
  if (first === "triage") {
    if (rest[0] !== "release") return { error: USAGE };
    const values = flags(rest.slice(1), ["--reason"]);
    if ("error" in values) return { error: `Use --reason <text>.\n${USAGE}` };
    const reason = reasonOf(values);
    return typeof reason === "string"
      ? { kind: "triage-release", reason }
      : reason;
  }
  if (first === "abandon") {
    const values = flags(rest, ["--assignment", "--reason"]);
    if ("error" in values) return values;
    const assignment = assignmentOf(values);
    if (typeof assignment !== "string") return assignment;
    const reason = reasonOf(values);
    return typeof reason === "string"
      ? { kind: "abandon", assignment, reason }
      : reason;
  }
  if (first === "pause" || first === "resume") {
    const values = flags(rest, ["--assignment"]);
    if ("error" in values) return values;
    const assignment = assignmentOf(values);
    return typeof assignment === "string"
      ? { kind: first, assignment }
      : assignment;
  }
  return { error: USAGE };
}

export function formatRow(row: AssignmentRow): string {
  return [
    row.id,
    `#${row.issue}`,
    row.runner,
    row.mode,
    row.status,
    ...(row.paused ? ["paused"] : []),
    `since ${row.createdAt}`,
  ].join("  ");
}

/** Runs one parsed command and returns its output lines. */
export async function runCommand(
  command: ControlPlaneCommand,
  client: CommandClient,
  requester: string,
): Promise<string[]> {
  switch (command.kind) {
    case "list": {
      const rows = await client.assignments({});
      return rows.length ? rows.map(formatRow) : ["No active assignments."];
    }
    case "abandon": {
      const done = await client.abandonAssignment(command.assignment, {
        requester,
        reason: command.reason,
      });
      return [
        `Abandoned assignment ${done.id} for issue #${done.issue}. The issue is ready again.`,
        `If a runner is still running issue #${done.issue}, it stops at its next status write. Stop it first to avoid that.`,
      ];
    }
    case "pause": {
      const done = await client.pauseAssignment(command.assignment, {
        requester,
      });
      return [`Paused assignment ${done.id} (issue #${done.issue}).`];
    }
    case "resume": {
      const done = await client.resumeAssignment(command.assignment, {
        requester,
      });
      return [`Resumed assignment ${done.id} (issue #${done.issue}).`];
    }
    case "triage-release": {
      const answer = await client.forceReleaseTriageLock({
        requester,
        reason: command.reason,
      });
      return [
        answer.result === "free"
          ? "No one holds the triage lock."
          : `Released the triage lock held by ${answer.holder}. Triage is due.`,
      ];
    }
  }
}
