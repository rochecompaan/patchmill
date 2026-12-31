import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { join } from "node:path";
import { errorMessage } from "../kernel/errors.ts";
import type { StatusUpdate, WorkflowState } from "../kernel/workflow-state.ts";
import { isRecord, validateNewEvent } from "../ledger/catalog.ts";
import { EVENT_CATALOG } from "../ledger/events.ts";
import {
  MAX_STEP_NOTE,
  STEP_END_STATUSES,
  STEP_ENDED_BY,
  STEP_GUARD_RESULTS,
  type EventLedger,
  type NewLedgerEvent,
  type RunnerIdentity,
} from "../ledger/types.ts";
import type { EndStatus, Target } from "./definition.ts";

export type EndedBy = (typeof STEP_ENDED_BY)[number];
export type HistoryEntry = {
  step: string;
  visit: number;
  /** Absent for `step set`. */
  exit?: string;
  target: Target;
  by: EndedBy;
  at: string;
  note?: string;
  guard: (typeof STEP_GUARD_RESULTS)[number];
  /** The ID of the request that made this change. */
  request?: string;
};
export type RunStatus =
  | { kind: "active" }
  | {
      kind: "stopped";
      reason: string;
      /** Only for the runner. */ output?: string;
    }
  | { kind: "ended"; status: EndStatus };
export type WorkflowRunState = {
  version: 1;
  runId: string;
  issue?: number;
  workflow: string;
  commit: string;
  digest: string;
  step: string;
  visit: number;
  /** The loop count of each step. */
  entries: Record<string, number>;
  values: Record<string, string>;
  status: RunStatus;
  history: HistoryEntry[];
  /** The number of the next event. Event numbers start at 1. */
  nextEvent: number;
  startedAt: string;
  unsentEvents: NewLedgerEvent[];
  /** Whether the issue has the status of this state. */
  statusSent: boolean;
};

const FILE = "state.json";

/** The folder of one run: its copied files, sessions, and archived state. */
export function runDir(dir: string, runId: string): string {
  return join(dir, runId);
}

/** Undefined without a file. Rejects a damaged or unknown one with its path. */
export async function readRunState(
  dir: string,
): Promise<WorkflowRunState | undefined> {
  const path = join(dir, FILE);
  let text: string;
  try {
    text = await fs.readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  try {
    const value: unknown = JSON.parse(text);
    checkState(value);
    return value;
  } catch (error) {
    throw new Error(
      `Damaged workflow run state in ${path}: ${errorMessage(error)}`,
      { cause: error },
    );
  }
}

/** Replaces the file in one step, so a failure leaves the old one whole. */
export async function writeRunState(
  dir: string,
  state: WorkflowRunState,
): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
  const path = join(dir, FILE);
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    const handle = await fs.open(temporary, "wx");
    try {
      await handle.writeFile(`${JSON.stringify(state, null, 2)}\n`);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(temporary, path);
  } catch (error) {
    await fs.rm(temporary, { force: true });
    throw error;
  }
}

/** Copies the ended run into its folder. The state of a new run replaces it here. */
export async function archiveRunState(dir: string): Promise<void> {
  const state = await readRunState(dir);
  if (!state) return;
  await writeRunState(runDir(dir, state.runId), state);
}

/** The state of one run, also when the run has ended and moved. */
export async function findRunState(
  dir: string,
  runId: string,
): Promise<WorkflowRunState | undefined> {
  const current = await readRunState(dir);
  return current?.runId === runId ? current : readRunState(runDir(dir, runId));
}

/** `state` with its start event. */
export function runStarted(
  state: WorkflowRunState,
  runner: RunnerIdentity,
): WorkflowRunState {
  const { runId, workflow, commit, digest } = state;
  return withEvent(state, state.startedAt, runner, {
    type: "workflow-run.started",
    payload: { runId, workflow, commit, digest },
  });
}

/** `state` with the event of `entry`. */
export function stepChanged(
  state: WorkflowRunState,
  entry: HistoryEntry,
  runner: RunnerIdentity,
): WorkflowRunState {
  const { step, visit, exit, target, by, guard } = entry;
  const note = entry.note?.slice(0, MAX_STEP_NOTE);
  return withEvent(state, entry.at, runner, {
    type: "workflow-step.changed",
    payload: {
      runId: state.runId,
      step,
      visit,
      ...(exit !== undefined ? { exit } : {}),
      ...target,
      by,
      // The ledger refuses half of a character that the cut left.
      ...(note ? { note: wellFormed(note) } : {}),
      guard,
    },
  });
}

function wellFormed(note: string): string {
  return note.replace(/[\uD800-\uDBFF]$/, "").toWellFormed();
}

type EventBody = NewLedgerEvent extends infer E
  ? E extends NewLedgerEvent
    ? Pick<E, "type" | "payload">
    : never
  : never;

function withEvent(
  state: WorkflowRunState,
  occurredAt: string,
  runner: RunnerIdentity,
  body: EventBody,
): WorkflowRunState {
  const event = {
    ...body,
    idempotencyKey: `workflow:${state.runId}:${state.nextEvent}`,
    occurredAt,
    runner,
    ...(state.issue !== undefined ? { issue: state.issue } : {}),
  } as NewLedgerEvent;
  return {
    ...state,
    nextEvent: state.nextEvent + 1,
    unsentEvents: [...state.unsentEvents, event],
  };
}

/** Sends events of every run in `dir`, oldest first. Returns warnings. */
export async function sendEvents(
  dir: string,
  ledger: EventLedger,
): Promise<string[]> {
  const warnings: string[] = [];
  const runs: { dir: string; state: WorkflowRunState }[] = [];
  const names = await fs.readdir(dir, { withFileTypes: true });
  for (const folder of [
    ...names
      .filter((name) => name.isDirectory())
      .map((name) => join(dir, name.name)),
    dir,
  ])
    try {
      const state = await readRunState(folder);
      if (state && state.unsentEvents.length > 0)
        runs.push({ dir: folder, state });
    } catch (error) {
      warnings.push(errorMessage(error));
    }
  // Later events wait, so that the ledger keeps their order.
  if (warnings.length > 0) return warnings;
  runs.sort((a, b) => a.state.startedAt.localeCompare(b.state.startedAt));
  for (const run of runs)
    try {
      await ledger.append(run.state.unsentEvents);
      await writeRunState(run.dir, { ...run.state, unsentEvents: [] });
    } catch (error) {
      warnings.push(`Workflow events not recorded: ${errorMessage(error)}`);
      break;
    }
  return warnings;
}

/** An agent's summary can hold private values, so the issue never shows it. */
function endText({ history, workflow }: WorkflowRunState): string {
  const last = history.at(-1);
  if (last?.note === undefined) return `Workflow ${workflow} ended.`;
  if (last.by === "maintainer") return last.note;
  return `Step "${last.step}" ended the run with the exit "${last.exit}". The run state on the runner has the summary of the agent.`;
}

/** The issue status that a run state stands for. */
export function statusOf(state: WorkflowRunState): StatusUpdate {
  const { status, runId } = state;
  if (status.kind === "active") return { status: "inProgress", runId };
  const summary =
    status.kind === "stopped"
      ? `${status.reason}${status.output ? " The run state on the runner has the details." : ""}`
      : endText(state);
  return {
    status: status.kind === "stopped" ? "needsInfo" : status.status,
    runId,
    summary,
  };
}

/** Skips a status that the issue already has. Returns warnings. */
export async function sendStatus(
  dir: string,
  workflowState: WorkflowState,
): Promise<string[]> {
  const state = await readRunState(dir);
  if (!state || state.issue === undefined || state.statusSent) return [];
  const update = statusOf(state);
  let warnings: string[] = [];
  try {
    const issue = await workflowState.issue(state.issue);
    if (issue.status !== update.status)
      warnings = await workflowState.setStatus(state.issue, update);
  } catch (error) {
    return [
      `Status of issue #${state.issue} not updated: ${errorMessage(error)}`,
    ];
  }
  await writeRunState(dir, { ...state, statusSent: true });
  return warnings;
}

type Check = (value: unknown) => boolean;
const isText: Check = (value) => typeof value === "string" && value !== "";
const isCount: Check = (value) => Number.isSafeInteger(value) && +value! >= 0;
const maybe =
  (check: Check): Check =>
  (value) =>
    value === undefined || check(value);
const mapOf =
  (check: Check): Check =>
  (value) =>
    isRecord(value) && Object.values(value).every(check);
const listOf =
  (check: Check): Check =>
  (value) =>
    Array.isArray(value) && value.every(check);
const among =
  (words: readonly string[]): Check =>
  (value) =>
    words.includes(value as string);

const isTarget: Check = (value) =>
  isRecord(value) &&
  ("goto" in value
    ? isText(value.goto) && !("end" in value)
    : among(STEP_END_STATUSES)(value.end));

const isStatus: Check = (value) =>
  isRecord(value) &&
  (value.kind === "active" ||
    (value.kind === "stopped" &&
      typeof value.reason === "string" &&
      maybe((output) => typeof output === "string")(value.output)) ||
    (value.kind === "ended" && among(STEP_END_STATUSES)(value.status)));

const ENTRY: Record<keyof HistoryEntry, Check> = {
  step: isText,
  visit: isCount,
  exit: maybe(isText),
  target: isTarget,
  by: among(STEP_ENDED_BY),
  at: isText,
  note: maybe((value) => typeof value === "string"),
  guard: among(STEP_GUARD_RESULTS),
  request: maybe(isText),
};

const STATE: Record<keyof WorkflowRunState, Check> = {
  version: (value) => value === 1,
  runId: isText,
  issue: maybe(isCount),
  workflow: isText,
  commit: isText,
  digest: isText,
  step: isText,
  visit: isCount,
  entries: mapOf(isCount),
  values: mapOf((value) => typeof value === "string"),
  status: isStatus,
  history: listOf(
    (value) =>
      isRecord(value) &&
      Object.entries(ENTRY).every(([key, check]) => check(value[key])),
  ),
  nextEvent: isCount,
  startedAt: isText,
  unsentEvents: Array.isArray,
  statusSent: (value) => typeof value === "boolean",
};

function checkState(value: unknown): asserts value is WorkflowRunState {
  if (!isRecord(value)) throw new Error("it is not an object");
  // The version first: another version can have other fields.
  if (value.version !== 1)
    throw new Error(`unknown format version ${String(value.version)}`);
  for (const [key, check] of Object.entries(STATE))
    if (!check(value[key])) throw new Error(`${key} is not valid`);
  for (const [index, event] of (value.unsentEvents as unknown[]).entries())
    try {
      validateNewEvent(EVENT_CATALOG, event);
    } catch (error) {
      throw new Error(`unsentEvents[${index}]: ${errorMessage(error)}`, {
        cause: error,
      });
    }
}
