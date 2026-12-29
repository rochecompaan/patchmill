import type { RunnerIdentity } from "../ledger/types.ts";
import type { Failure } from "./engine-text.ts";
import {
  statusOf,
  stepChanged,
  type HistoryEntry,
  type WorkflowRunState,
} from "./state.ts";

/** How often exits can lead to one step before the run stops. */
const LOOP_LIMIT = 20;

/** Ends or moves the current step, with its history entry and its event. */
export function changeStep(
  state: WorkflowRunState,
  entry: HistoryEntry,
  runner: RunnerIdentity,
  values: Record<string, string> = {},
): WorkflowRunState {
  const { target } = entry;
  const next: WorkflowRunState = {
    ...state,
    // A maintainer's change starts every loop count again.
    entries: entry.by === "maintainer" ? {} : state.entries,
    values: { ...state.values, ...values },
    history: [...state.history, entry],
  };
  if ("end" in target) next.status = { kind: "ended", status: target.end };
  else {
    next.step = target.goto;
    next.visit += 1;
    next.status = { kind: "active" };
    if (entry.by !== "maintainer") {
      const known = Object.hasOwn(next.entries, target.goto);
      const count = (known ? next.entries[target.goto]! : 0) + 1;
      next.entries = { ...next.entries, [target.goto]: count };
      if (count > LOOP_LIMIT)
        next.status = {
          kind: "stopped",
          reason: `Exits led to step "${target.goto}" ${count} times. Patchmill stopped a possible endless loop.`,
        };
    }
  }
  return stepChanged(withStatusSent(state, next), entry, runner);
}

export function stopRun(
  state: WorkflowRunState,
  failure: Failure,
): WorkflowRunState {
  return withStatusSent(state, {
    ...state,
    status: { kind: "stopped", ...failure },
  });
}

/** A stopped run starts its step again, as a new visit. */
export function restartRun(state: WorkflowRunState): WorkflowRunState {
  return withStatusSent(state, {
    ...state,
    visit: state.visit + 1,
    entries: {},
    status: { kind: "active" },
  });
}

/** `done` and `unsuitable` are final. `needs-info` keeps the run on its step. */
export function isFinal(state: WorkflowRunState): boolean {
  return state.status.kind === "ended" && state.status.status !== "needsInfo";
}

/** A new issue status is not sent yet. The same status needs no new write. */
function withStatusSent(
  before: WorkflowRunState,
  after: WorkflowRunState,
): WorkflowRunState {
  const same = statusOf(before).status === statusOf(after).status;
  return { ...after, statusSent: before.statusSent && same };
}
