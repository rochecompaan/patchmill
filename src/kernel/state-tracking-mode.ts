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
import {
  localWorkSource,
  type LocalWorkSourceInput,
} from "./runner/local-work-source.ts";
import type { WorkSource } from "./runner/shell.ts";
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
  readonly run:
    | {
        allowed: true;
        createWorkSource(input: LocalWorkSourceInput): WorkSource;
      }
    | { allowed: false; reason: string };
  /** Opens the Event ledger of this mode; rejects on a corrupt ledger. */
  openEventLedger(input: OpenEventLedgerInput): Promise<EventLedger>;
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

const LABELS_MODE: StateTrackingMode = {
  name: "labels",
  createWorkflowState: ({ config, host }) =>
    new LabelWorkflowState(host, config.labels),
  statusTitles: (config) => config.labels,
  labelsSetup: { allowed: true },
  doctorWorkflowCheck: "labels",
  ignoredStatePaths: [],
  run: { allowed: true, createWorkSource: localWorkSource },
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
  run: { allowed: true, createWorkSource: localWorkSource },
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
  // Commands that use this backend fail at once on an outage. Run attempts
  // that wait come with patchmill run (#360).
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
    allowed: false,
    reason: "patchmill run does not support control-plane mode yet (#360).",
  },
  release: {
    allowed: false,
    reason:
      "patchmill release does not work in control-plane mode. Use patchmill control-plane abandon (#360).",
  },
  runOnce: {
    allowed: false,
    reason:
      "patchmill run-once without --interactive does not work in control-plane mode. Use patchmill run (#360).",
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
  openEventLedger: () =>
    Promise.reject(
      new Error(
        "The Event ledger does not support control-plane mode yet (#491).",
      ),
    ),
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
