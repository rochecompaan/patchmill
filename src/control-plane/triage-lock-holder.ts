import { randomUUID } from "node:crypto";
import { errorMessage } from "../kernel/errors.ts";
import { ControlPlaneError, type TriageLockClient } from "./client.ts";

/** How often a holder renews its lease. The lease is 10 minutes. */
export const TRIAGE_RENEW_INTERVAL_MS = 60_000;

export type TriageLockClock = {
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
};

const SYSTEM_CLOCK: TriageLockClock = {
  setInterval: (fn, ms) => {
    const handle = setInterval(fn, ms);
    // A pending renewal must not keep the process alive on its own.
    handle.unref();
    return handle;
  },
  clearInterval: (handle) =>
    clearInterval(handle as ReturnType<typeof setInterval>),
};

/** The reason of a held lock's signal when the control plane refused it. */
export class TriageLockLostError extends Error {
  constructor(options?: ErrorOptions) {
    super("The triage lock was lost.", options);
    this.name = "TriageLockLostError";
  }
}

export type HeldTriageLock = {
  /** Aborts when the control plane refuses a renewal. */
  readonly signal: AbortSignal;
  /** Renews the lease. Throws on any error. Pass to runTriage as beforeWrite. */
  beforeWrite(): Promise<void>;
  /** Stops renewal and releases. Never throws; returns a warning on failure. */
  release(finished: boolean): Promise<string | undefined>;
};

export type HoldTriageLockResult =
  | { kind: "held"; lock: HeldTriageLock }
  | { kind: "busy"; holder: string; since: string }
  | { kind: "none" };

const isLockConflict = (error: unknown) =>
  error instanceof ControlPlaneError && error.code === "lock-conflict";
const isTransport = (error: unknown) =>
  error instanceof ControlPlaneError && error.kind === "transport";

/**
 * Takes the triage lock for one caller. While it is held, the lease is
 * renewed every minute until `release`. The lock ID stays inside.
 */
export async function holdTriageLock(input: {
  client: TriageLockClient;
  holder: string;
  requireDue: boolean;
  clock?: TriageLockClock;
  newLockId?: () => string;
}): Promise<HoldTriageLockResult> {
  const { client } = input;
  const clock = input.clock ?? SYSTEM_CLOCK;
  const lockId = (input.newLockId ?? randomUUID)();
  const request = {
    lockId,
    holder: input.holder,
    requireDue: input.requireDue,
  };
  let answer;
  try {
    answer = await client.takeTriageLock(request);
  } catch (error) {
    // The take may have succeeded; the same lock ID makes a retry safe.
    if (!isTransport(error)) throw error;
    answer = await client.takeTriageLock(request);
  }
  if (answer.result === "busy")
    return { kind: "busy", holder: answer.holder, since: answer.since };
  if (answer.result === "none") return { kind: "none" };

  const controller = new AbortController();
  let releasing = false;
  let released: Promise<string | undefined> | undefined;
  let renewing = false;
  const lose = (cause: unknown) => {
    if (releasing || controller.signal.aborted) return;
    clock.clearInterval(timer);
    controller.abort(new TriageLockLostError({ cause }));
  };
  const timer = clock.setInterval(() => {
    if (renewing || releasing || controller.signal.aborted) return;
    renewing = true;
    client.renewTriageLock({ lockId }).then(
      () => {
        renewing = false;
      },
      (error: unknown) => {
        renewing = false;
        // Other errors keep the lock: the lease covers the next tries.
        if (isLockConflict(error)) lose(error);
      },
    );
  }, TRIAGE_RENEW_INTERVAL_MS);

  const lock: HeldTriageLock = {
    signal: controller.signal,
    async beforeWrite() {
      if (controller.signal.aborted) throw controller.signal.reason;
      try {
        await client.renewTriageLock({ lockId });
      } catch (error) {
        if (isLockConflict(error)) lose(error);
        throw error;
      }
    },
    release(finished) {
      if (released) return released;
      releasing = true;
      clock.clearInterval(timer);
      released = (async () => {
        // The control plane can only answer lock-conflict.
        if (controller.signal.aborted) return undefined;
        try {
          await client.releaseTriageLock({ lockId, finished });
          return undefined;
        } catch (error) {
          return `Cannot release the triage lock: ${errorMessage(error)}`;
        }
      })();
      return released;
    },
  };
  return { kind: "held", lock };
}
