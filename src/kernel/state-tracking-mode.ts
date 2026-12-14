import { join } from "node:path";
import type { PatchmillConfig } from "../config/config.ts";
import {
  connectControlPlane,
  type ControlPlaneClient,
} from "../control-plane/client.ts";
import type { Host } from "../host/types.ts";
import { openCloneLocalLedger } from "../ledger/clone-local.ts";
import type { EventLedger } from "../ledger/types.ts";
import { runCommand, type CommandRunner } from "../process/command.ts";
import { STATE_DIR, stateDir, StateStore } from "../state/store.ts";
import { ControlPlaneWorkflowState } from "./control-plane-workflow.ts";
import { LabelWorkflowState } from "./label-workflow.ts";
import { LocalWorkflowState } from "./local-workflow.ts";
import { EVENT_LEDGER_FILE, patchmillCloneDir } from "./runner/clone-dir.ts";
import { controlPlaneWorkSource } from "./runner/control-plane-work-source.ts";
import { localTriageGate } from "./runner/local-triage-gate.ts";
import {
  localWorkSource,
  type LocalWorkSourceInput,
} from "./runner/local-work-source.ts";
import { NO_TRIAGE_GATE } from "./runner/no-triage-gate.ts";
import type { TriageGate, WorkSource } from "./runner/shell.ts";
import {
  WORKFLOW_STATUS_TITLES,
  type WorkflowState,
  type WorkflowStatus,
} from "./workflow-state.ts";

export type WorkflowStateInput = {
  config: PatchmillConfig;
  host: Host;
  repoRoot: string;
  now: () => Date;
  warn: (message: string) => void;
  /** Runs git to read the repository key in control-plane mode. */
  runner?: CommandRunner;
  /** Environment with the control-plane URL and token. */
  env?: NodeJS.ProcessEnv;
};

/** What `patchmill run` gives the mode to build its Work source. */
export type WorkSourceInput = LocalWorkSourceInput & {
  /** Set in control-plane mode; the other modes ignore it. */
  runnerName?: string;
  env: NodeJS.ProcessEnv;
  random(): number;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
};

export type RunAnswer =
  | {
      allowed: true;
      /** Whether `patchmill run` needs `--runner` or `PATCHMILL_RUNNER`. */
      needsRunnerName: boolean;
      createWorkSource(input: WorkSourceInput): WorkSource;
      createTriageGate(input: {
        intervalMs: number;
        now: () => Date;
      }): TriageGate;
    }
  | { allowed: false; reason: string };

export type Gate = { allowed: true } | { allowed: false; reason: string };
const ALLOWED: Gate = { allowed: true };

export type OpenEventLedgerInput = {
  repoRoot: string;
  runner: CommandRunner;
  now: () => Date;
  /** Called once, only when the open created a new ledger. */
  onCreate?: (created: { path: string; ledgerId: string }) => void;
};

/** Every mode-dependent answer that commands need, one object per mode. */
export type StateTrackingMode = {
  readonly name: PatchmillConfig["workflow"]["stateTracking"];
  createWorkflowState(input: WorkflowStateInput): WorkflowState;
  /** The names to print for each workflow status. */
  statusTitles(config: PatchmillConfig): Record<WorkflowStatus, string>;
  readonly labelsSetup: Gate;
  readonly doctorWorkflowCheck: "labels" | "state" | "control-plane";
  readonly release: Gate;
  /** Plain `run-once`, without `--interactive`. */
  readonly runOnce: Gate;
  readonly interactiveRunOnce: Gate;
  readonly triage: Gate;
  /**
   * The control-plane client that `patchmill triage` takes the triage lock
   * with, or undefined when the mode has no triage lock.
   */
  triageLockClient(input: WorkflowStateInput): ControlPlaneClient | undefined;
  /** Whether triage posts its summary as an issue comment. */
  readonly triagePostsComments: boolean;
  /** `patchmill control-plane` and its subcommands. */
  readonly controlPlaneCommands: Gate;
  /** Where `patchmill status` reads from. */
  readonly status:
    | { kind: "local" }
    | { kind: "control-plane" }
    | { kind: "refused"; reason: string };
  /** The board data source that `patchmill serve` builds. */
  readonly serve: "file" | "control-plane";
  /** Extra paths that must be ignored by Git in this mode. */
  readonly ignoredStatePaths: readonly string[];
  /** Whether `patchmill run` may start, and the work source it uses. */
  readonly run: RunAnswer;
  /**
   * Opens the Event ledger of this mode; rejects on a corrupt ledger.
   * Undefined when the mode has no Event ledger.
   */
  openEventLedger(
    input: OpenEventLedgerInput,
  ): Promise<EventLedger | undefined>;
};

const CONTROL_PLANE_ONLY =
  'patchmill control-plane requires workflow.stateTracking "control-plane".';

/** A lazy client: it reads the URL, token, and repository key on first use. */
function controlPlaneClient(input: WorkflowStateInput): ControlPlaneClient {
  return connectControlPlane({
    config: input.config,
    env: input.env ?? process.env,
    host: input.host,
    runner: input.runner ?? runCommand,
    repoRoot: input.repoRoot,
  });
}

/** Labels and local modes keep the Event ledger in the clone directory. */
async function openCloneDirLedger(
  input: OpenEventLedgerInput,
): Promise<EventLedger> {
  const dir = await patchmillCloneDir(input.repoRoot, input.runner);
  return openCloneLocalLedger({
    path: join(dir, EVENT_LEDGER_FILE),
    now: input.now,
    ...(input.onCreate ? { onCreate: input.onCreate } : {}),
  });
}

const LOCAL_RUN: RunAnswer = {
  allowed: true,
  needsRunnerName: false,
  createWorkSource: localWorkSource,
  createTriageGate: localTriageGate,
};

/** The control-plane Work source, with a client built from `env`. */
function controlPlaneRunSource(input: WorkSourceInput): WorkSource {
  if (!input.runnerName)
    throw new Error("A control-plane runner needs a runner name.");
  const { config, deps } = input;
  return controlPlaneWorkSource({
    config,
    deps,
    runOneIssue: input.runOneIssue,
    client: controlPlaneClient({
      config,
      host: deps.host,
      repoRoot: deps.repoRoot,
      now: deps.now,
      warn: deps.output.stderr,
      runner: deps.runner,
      env: input.env,
    }),
    runnerName: input.runnerName,
    backoff: config.run.waitBackoff,
    random: input.random,
    sleep: input.sleep,
  });
}

const LABELS_MODE: StateTrackingMode = {
  name: "labels",
  createWorkflowState: ({ config, host }) =>
    new LabelWorkflowState(host, config.labels),
  statusTitles: (config) => config.labels,
  labelsSetup: { allowed: true },
  doctorWorkflowCheck: "labels",
  ignoredStatePaths: [],
  run: LOCAL_RUN,
  release: ALLOWED,
  runOnce: ALLOWED,
  interactiveRunOnce: ALLOWED,
  triage: ALLOWED,
  triageLockClient: () => undefined,
  triagePostsComments: true,
  controlPlaneCommands: { allowed: false, reason: CONTROL_PLANE_ONLY },
  status: {
    kind: "refused",
    reason:
      'patchmill status requires workflow.stateTracking "local" or "control-plane".',
  },
  serve: "file",
  openEventLedger: openCloneDirLedger,
};

const LOCAL_MODE: StateTrackingMode = {
  name: "local",
  createWorkflowState: ({ host, repoRoot, now, warn }) =>
    new LocalWorkflowState({
      host,
      store: new StateStore(stateDir(repoRoot), warn),
      now,
      warn,
    }),
  statusTitles: () => WORKFLOW_STATUS_TITLES,
  labelsSetup: {
    allowed: false,
    reason: "Local state mode does not use labels.",
  },
  doctorWorkflowCheck: "state",
  ignoredStatePaths: [`${STATE_DIR}/`],
  run: LOCAL_RUN,
  release: ALLOWED,
  runOnce: ALLOWED,
  interactiveRunOnce: ALLOWED,
  triage: ALLOWED,
  triageLockClient: () => undefined,
  triagePostsComments: false,
  controlPlaneCommands: { allowed: false, reason: CONTROL_PLANE_ONLY },
  status: { kind: "local" },
  serve: "file",
  openEventLedger: openCloneDirLedger,
};

const CONTROL_PLANE_MODE: StateTrackingMode = {
  name: "control-plane",
  // Commands that use this backend fail at once on an outage. The Run
  // attempts of patchmill run build their own backend, which waits.
  createWorkflowState: (input) =>
    new ControlPlaneWorkflowState({
      client: controlPlaneClient(input),
      host: input.host,
      outages: { kind: "fail" },
    }),
  statusTitles: () => WORKFLOW_STATUS_TITLES,
  labelsSetup: {
    allowed: false,
    reason: "Control-plane mode does not use labels.",
  },
  doctorWorkflowCheck: "control-plane",
  ignoredStatePaths: [],
  run: {
    allowed: true,
    needsRunnerName: true,
    createWorkSource: controlPlaneRunSource,
    createTriageGate: () => NO_TRIAGE_GATE,
  },
  release: {
    allowed: false,
    reason:
      "patchmill release does not work in control-plane mode. Use patchmill control-plane abandon.",
  },
  runOnce: {
    allowed: false,
    reason:
      "patchmill run-once without --interactive does not work in control-plane mode. Use patchmill run.",
  },
  interactiveRunOnce: {
    allowed: false,
    reason:
      "patchmill run-once --interactive does not support control-plane mode yet (#362).",
  },
  triage: ALLOWED,
  triageLockClient: (input) => controlPlaneClient(input),
  triagePostsComments: false,
  controlPlaneCommands: ALLOWED,
  status: { kind: "control-plane" },
  serve: "control-plane",
  // The Event ledger of control-plane mode comes with #491.
  openEventLedger: () => Promise.resolve(undefined),
};

export function stateTrackingMode(config: PatchmillConfig): StateTrackingMode {
  const name = config.workflow.stateTracking;
  switch (name) {
    case "labels":
      return LABELS_MODE;
    case "local":
      return LOCAL_MODE;
    case "control-plane":
      return CONTROL_PLANE_MODE;
    default: {
      const unknown: never = name;
      throw new Error(`Unknown state-tracking mode: ${String(unknown)}`);
    }
  }
}
