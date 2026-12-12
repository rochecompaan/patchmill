import { workerData } from "node:worker_threads";
import { openCloneLocalLedger } from "../src/ledger/clone-local.ts";

/** Appends a started and a finished Run attempt, `count` times. */
const { path, prefix, count } = workerData as {
  path: string;
  prefix: string;
  count: number;
};
const ledger = await openCloneLocalLedger({ path, now: () => new Date() });
const runner = { name: prefix, instanceId: prefix };
for (let i = 0; i < count; i += 1) {
  const common = {
    occurredAt: new Date().toISOString(),
    runner,
    issue: 1,
    runAttemptId: `${prefix}-${i}`,
  };
  await ledger.append([
    {
      ...common,
      type: "run-attempt.started",
      payload: {},
      idempotencyKey: `${prefix}-${i}-start`,
    },
  ]);
  await ledger.append([
    {
      ...common,
      type: "run-attempt.finished",
      payload: { status: "completed" },
      idempotencyKey: `${prefix}-${i}-finish`,
    },
  ]);
}
await ledger.close();
