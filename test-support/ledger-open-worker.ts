import { join } from "node:path";
import { workerData } from "node:worker_threads";
import { openCloneLocalLedger } from "../src/ledger/clone-local.ts";

/** Opens and closes `count` ledgers in `dir`, which start out missing. */
const { dir, count } = workerData as { dir: string; count: number };
for (let i = 0; i < count; i += 1) {
  const ledger = await openCloneLocalLedger({
    path: join(dir, `ledger-${i}.sqlite`),
    now: () => new Date(),
  });
  await ledger.close();
}
