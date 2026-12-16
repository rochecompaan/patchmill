import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { Facts } from "./facts.ts";
import type { PullRequest } from "../host/types.ts";
import type {
  RunSnapshot,
  RunState,
  RunWait,
  RunWaitKind,
  ObservedRunOutcome,
} from "./run-snapshot.ts";

export type RunProgress = {
  schemaVersion: 1;
  issue: number;
  title: string | null;
  runId: string;
  startedAt: string;
  updatedAt: string;
  state: RunState;
  phase: NonNullable<RunSnapshot["phase"]> | null;
  session: number;
  interactive: boolean;
  facts: {
    stage: Facts["stage"];
    branch: string;
    baseBranch: string;
    specPath: string | null;
    planPath: string | null;
    parentSpec: { issue: number; path: string } | null;
    pullRequest: PullRequest | null;
  } | null;
  summary: string | null;
  outcome: ObservedRunOutcome | null;
  waits: readonly RunWait[];
};
const WAIT_KINDS: ReadonlySet<string> = new Set<RunWaitKind>([
  "question",
  "guidance",
  "gate",
  "review",
  "supervisor",
  "dialog",
]);
const object = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const timestamp = (v: unknown): v is string =>
  typeof v === "string" &&
  /^\d{4}-\d\d-\d\dT.*Z$/.test(v) &&
  Number.isFinite(Date.parse(v));
const artifactPath = (v: unknown) =>
  v === null ||
  (typeof v === "string" &&
    v.length > 0 &&
    !/^[\\/]|^[a-z]:|[\\\0]/i.test(v) &&
    !v.split("/").some((p) => p === ".." || p === "." || p === ""));
function parentSpec(v: unknown): boolean {
  return (
    v === undefined ||
    v === null ||
    (object(v) &&
      Number.isSafeInteger(v.issue) &&
      Number(v.issue) > 0 &&
      typeof v.path === "string" &&
      artifactPath(v.path))
  );
}
function pullRequest(v: unknown): boolean {
  if (v === null) return true;
  if (!object(v)) return false;
  return (
    Number.isSafeInteger(v.number) &&
    Number(v.number) > 0 &&
    ["url", "body", "headBranch", "baseBranch"].every(
      (k) => typeof v[k] === "string",
    ) &&
    (v.headRepository === null || typeof v.headRepository === "string") &&
    typeof v.draft === "boolean" &&
    ["open", "merged", "closed"].includes(String(v.state))
  );
}

function parseWaits(v: unknown): readonly RunWait[] | undefined {
  if (v === undefined) return [];
  if (!Array.isArray(v)) return undefined;
  const result: RunWait[] = [];
  for (const item of v) {
    if (
      !object(item) ||
      typeof item.id !== "string" ||
      item.id.length === 0 ||
      typeof item.kind !== "string" ||
      !WAIT_KINDS.has(item.kind) ||
      typeof item.reason !== "string" ||
      item.reason.length === 0 ||
      !timestamp(item.startedAt) ||
      typeof item.terminalOnly !== "boolean"
    )
      return undefined;
    result.push({
      id: item.id,
      kind: item.kind as RunWaitKind,
      reason: item.reason,
      startedAt: item.startedAt,
      terminalOnly: item.terminalOnly,
    });
  }
  return result;
}

/** Reject damaged observations; disk records never drive kernel decisions. */
export function parseRunProgress(
  value: unknown,
  issue: number,
): RunProgress | undefined {
  if (
    !object(value) ||
    value.schemaVersion !== 1 ||
    value.issue !== issue ||
    !Number.isSafeInteger(issue) ||
    issue < 1 ||
    !(
      value.title === undefined ||
      value.title === null ||
      typeof value.title === "string"
    ) ||
    typeof value.runId !== "string" ||
    !/^\d{8}-\d{6}-[a-f0-9]{4}$/.test(value.runId) ||
    !timestamp(value.startedAt) ||
    !timestamp(value.updatedAt) ||
    ![
      "deriving",
      "planning",
      "implementation",
      "gate-wait",
      "review-wait",
      "blocked",
      "ended",
    ].includes(String(value.state)) ||
    ![null, "planning", "implementation"].includes(value.phase as null) ||
    !Number.isSafeInteger(value.session) ||
    Number(value.session) < 0 ||
    typeof value.interactive !== "boolean" ||
    !(value.summary === null || typeof value.summary === "string")
  )
    return undefined;
  const waits = parseWaits(value.waits);
  if (!waits) return undefined;
  const f = value.facts;
  if (
    f !== null &&
    (!object(f) ||
      !["spec", "plan", "implementation"].includes(String(f.stage)) ||
      typeof f.branch !== "string" ||
      typeof f.baseBranch !== "string" ||
      !artifactPath(f.specPath) ||
      !artifactPath(f.planPath) ||
      !parentSpec(f.parentSpec) ||
      !pullRequest(f.pullRequest))
  )
    return undefined;
  const o = value.outcome;
  if (
    o !== null &&
    (!object(o) ||
      !["completed", "stopped", "paused"].includes(String(o.status)) ||
      !["done", "inProgress", "needsInfo"].includes(String(o.label)))
  )
    return undefined;
  if (value.state === "ended" && o === null) return undefined;
  return {
    schemaVersion: 1,
    issue,
    title: value.title === undefined ? null : value.title,
    runId: value.runId,
    startedAt: value.startedAt,
    updatedAt: value.updatedAt,
    state: value.state as RunState,
    phase: value.phase as RunProgress["phase"],
    session: Number(value.session),
    interactive: value.interactive,
    facts:
      f === null
        ? null
        : ({
            stage: f.stage,
            branch: f.branch,
            baseBranch: f.baseBranch,
            specPath: f.specPath,
            planPath: f.planPath,
            parentSpec: f.parentSpec ?? null,
            pullRequest: f.pullRequest,
          } as RunProgress["facts"]),
    summary: value.summary,
    outcome: o as RunProgress["outcome"],
    waits,
  };
}

export function projectRunProgress(
  snapshot: RunSnapshot,
  interactive: boolean,
  now: Date,
): RunProgress {
  const f = snapshot.facts;
  return {
    schemaVersion: 1,
    issue: snapshot.issue,
    title: snapshot.title ?? null,
    runId: snapshot.runId,
    startedAt: snapshot.startedAt,
    updatedAt: now.toISOString(),
    state: snapshot.state,
    phase: snapshot.phase ?? null,
    session: snapshot.session,
    interactive,
    facts: f
      ? {
          stage: f.stage,
          branch: f.branch,
          baseBranch: f.baseBranch,
          specPath: f.specPath ?? null,
          planPath: f.planPath ?? null,
          parentSpec: f.parentSpec ?? null,
          pullRequest: f.pullRequest ? { ...f.pullRequest, body: "" } : null,
        }
      : null,
    summary: snapshot.summary ?? null,
    outcome: snapshot.outcome ?? null,
    waits: snapshot.waits ? [...snapshot.waits] : [],
  };
}

export async function writeRunProgress(
  issueDir: string,
  record: RunProgress,
): Promise<void> {
  await fs.mkdir(issueDir, { recursive: true });
  const temporary = join(issueDir, `.progress-${randomUUID()}.tmp`);
  try {
    await fs.writeFile(temporary, JSON.stringify(record));
    await fs.rename(temporary, join(issueDir, "progress.json"));
  } finally {
    await fs.rm(temporary, { force: true });
  }
}
