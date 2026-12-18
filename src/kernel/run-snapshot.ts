import { join } from "node:path";
import type { Facts } from "./facts.ts";
import type { Phase } from "./phase.ts";
import { sumSessionUsage, type PiUsage } from "./pi-cost.ts";
import type { CleanupResult } from "./merged-cleanup.ts";

export type RunState =
  | "deriving"
  | "planning"
  | "implementation"
  | "gate-wait"
  | "review-wait"
  | "blocked"
  | "ended";
export type ObservedRunOutcome = {
  status: "completed" | "stopped" | "paused";
  label: "done" | "inProgress" | "needsInfo";
};
export type RunWaitKind =
  | "question"
  | "guidance"
  | "gate"
  | "review"
  | "supervisor"
  | "dialog";

export type RunWait = {
  readonly id: string;
  readonly kind: RunWaitKind;
  readonly reason: string;
  readonly startedAt: string;
  readonly terminalOnly: boolean;
};

export type WaitTracker = {
  readonly runId: string;
  open(wait: RunWait): void;
  close(id: string): void;
};

export type RunSnapshot = {
  issue: number;
  title?: string;
  runId: string;
  runDir: string;
  startedAt: string;
  state: RunState;
  phase?: Phase;
  session: number;
  facts?: Facts;
  usage?: PiUsage;
  summary?: string;
  outcome?: ObservedRunOutcome;
  /** Merged-issue cleanup result; absent when cleanup did not run. */
  cleanup?: CleanupResult["status"];
  waits?: readonly RunWait[];
};

/** Write-only progress projection; never drives the run's decisions. */
export function runSnapshot(
  identity: Pick<RunSnapshot, "issue" | "runId" | "runDir" | "startedAt">,
  observe: ((snapshot: RunSnapshot) => void) | undefined,
  report: (line: string) => void,
  persist?: (snapshot: RunSnapshot) => Promise<void>,
) {
  let current: RunSnapshot = { ...identity, state: "deriving", session: 0 };
  let pending: Promise<void> | undefined;
  const warning = (kind: string, error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    report(`Run snapshot ${kind} failed: ${message.replace(/[\r\n]+/g, " ")}`);
  };
  const enqueue = (snapshotValue: RunSnapshot, shouldObserve: boolean) => {
    const step = async () => {
      try {
        await persist?.(snapshotValue);
      } catch (error) {
        warning("persistence", error);
      }
      if (shouldObserve) {
        try {
          observe?.(snapshotValue);
        } catch (error) {
          warning("observer", error);
        }
      }
    };
    const next = pending ? pending.then(step, step) : step();
    pending = next;
    void next.finally(() => {
      if (pending === next) pending = undefined;
    });
    return next;
  };
  const save = (snapshotValue: RunSnapshot) => enqueue(snapshotValue, false);
  const emit = (update: Partial<RunSnapshot>) => {
    current = { ...current, ...update };
    return enqueue(current, true);
  };
  return {
    title(title: string) {
      current = { ...current, title };
    },
    async deriving() {
      current = { ...current };
      delete current.phase;
      await emit({ state: "deriving" });
    },
    async facts(facts: Facts) {
      current = { ...current, facts };
      await save(current);
    },
    phase: (phase: Phase, session: number) =>
      emit({ state: phase, phase, session }),
    wait: (state: "gate-wait" | "review-wait" | "blocked") => emit({ state }),
    async openWait(wait: RunWait) {
      const existing = current.waits ?? [];
      const waits = [...existing.filter((w) => w.id !== wait.id), wait];
      await emit({ waits });
    },
    async closeWait(id: string) {
      const existing = current.waits;
      if (!existing?.some((w) => w.id === id)) return;
      await emit({ waits: existing.filter((w) => w.id !== id) });
    },
    async clearWaits() {
      if (!current.waits?.length) return;
      await emit({ waits: [] });
    },
    async flush() {
      while (pending) await pending;
    },
    async session() {
      const usage = await sumSessionUsage(join(identity.runDir, "sessions"));
      current = { ...current };
      delete current.usage;
      await emit(usage ? { usage } : {});
    },
    ended: (
      summary: string,
      outcome: ObservedRunOutcome,
      cleanup?: CleanupResult["status"],
    ) =>
      emit({
        state: "ended",
        summary,
        outcome,
        waits: [],
        ...(cleanup === undefined ? {} : { cleanup }),
      }),
  };
}
