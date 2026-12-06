import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { CONFIG_FILE } from "../../../config/config.ts";
import type {
  HeldTriageLock,
  holdTriageLock,
} from "../../../control-plane/triage-lock-holder.ts";
import { TriageLockLostError } from "../../../control-plane/triage-lock-holder.ts";
import type { TriageOptions } from "../../../kernel/triage.ts";
import { operatorName } from "../../operator-name.ts";
import { main } from "./main.ts";

type Hold = typeof holdTriageLock;

/** A held lock whose signal, renewals, and releases the test controls. */
function fakeLock() {
  const controller = new AbortController();
  const releases: boolean[] = [];
  let writes = 0;
  const lock: HeldTriageLock = {
    signal: controller.signal,
    beforeWrite: async () => {
      writes++;
    },
    release: async (finished) => {
      releases.push(finished);
      return undefined;
    },
  };
  return {
    lock,
    releases,
    writes: () => writes,
    lose: () => controller.abort(new TriageLockLostError()),
  };
}

async function harness(
  t: TestContext,
  stateTracking: "labels" | "local" | "control-plane" = "control-plane",
) {
  const root = await mkdtemp(join(tmpdir(), "patchmill-triage-cp-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    join(root, CONFIG_FILE),
    JSON.stringify({ workflow: { stateTracking } }),
  );
  const stdout: string[] = [];
  const stderr: string[] = [];
  const held = fakeLock();
  const holds: Parameters<Hold>[0][] = [];
  let answer: () => Promise<Awaited<ReturnType<Hold>>> = async () => ({
    kind: "held",
    lock: held.lock,
  });
  const hold: Hold = (input) => {
    holds.push(input);
    return answer();
  };
  return {
    stdout,
    stderr,
    held,
    holds,
    setAnswer: (next: typeof answer) => {
      answer = next;
    },
    run: (
      args: string[],
      runTriage: (
        options: TriageOptions,
      ) => Promise<unknown[]> = async () => [],
    ) =>
      main(args, {
        repoRoot: root,
        env: {},
        runner: async () => ({ code: 0, stdout: "", stderr: "" }),
        output: {
          stdout: (s: string) => stdout.push(s),
          stderr: (s: string) => stderr.push(s),
        },
        holdTriageLock: hold,
        runTriage: async (_config, _deps, options) =>
          (await runTriage(options)) as [],
      }),
  };
}

test("takes the lock with the operator's name and passes beforeWrite and a signal", async (t) => {
  const f = await harness(t);
  let seen: TriageOptions | undefined;
  assert.equal(
    await f.run([], async (options) => {
      seen = options;
      await options.beforeWrite?.();
      return [];
    }),
    0,
  );
  assert.equal(f.holds.length, 1);
  assert.equal(f.holds[0]!.holder, operatorName());
  assert.equal(f.holds[0]!.requireDue, false);
  assert.equal(f.held.writes(), 1);
  assert.equal(seen?.signal?.aborted, false);
  assert.deepEqual(f.held.releases, [true]);
  assert.deepEqual(f.stderr, []);
});

test("a busy lock prints its holder and exits 1 without triage", async (t) => {
  const f = await harness(t);
  f.setAnswer(async () => ({
    kind: "busy",
    holder: "runner-2",
    since: "2026-12-06T10:00:00.000Z",
  }));
  let ran = false;
  assert.equal(
    await f.run([], async () => {
      ran = true;
      return [];
    }),
    1,
  );
  assert.equal(ran, false);
  assert.deepEqual(f.stderr, [
    "Triage is running: runner-2 holds the triage lock since 2026-12-06T10:00:00.000Z.",
  ]);
});

test("Ctrl-C while the take is pending still releases, unfinished", async (t) => {
  const f = await harness(t);
  f.setAnswer(async () => {
    process.emit("SIGINT");
    return { kind: "held", lock: f.held.lock };
  });
  let ran = false;
  assert.equal(
    await f.run([], async () => {
      ran = true;
      return [];
    }),
    0,
  );
  assert.equal(ran, false);
  assert.deepEqual(f.held.releases, [false]);
});

test("--issue releases unfinished", async (t) => {
  const f = await harness(t);
  assert.equal(await f.run(["--issue", "5"]), 0);
  assert.deepEqual(f.held.releases, [false]);
});

test("Ctrl-C during triage releases once, unfinished, and exits 0", async (t) => {
  const f = await harness(t);
  const before = process.listeners("SIGINT");
  assert.equal(
    await f.run([], async (options) => {
      process.emit("SIGINT");
      assert.equal(options.signal?.aborted, true);
      return [];
    }),
    0,
  );
  assert.deepEqual(f.held.releases, [false]);
  assert.match(f.stdout.join("\n"), /cancelled/);
  assert.deepEqual(process.listeners("SIGINT"), before);
});

test("a throw in triage releases unfinished and exits 1", async (t) => {
  const f = await harness(t);
  assert.equal(
    await f.run([], async () => {
      throw new Error("triage failed");
    }),
    1,
  );
  assert.deepEqual(f.held.releases, [false]);
  assert.deepEqual(f.stderr, ["triage failed"]);
});

test("a lost lock aborts triage's signal, prints the lost text, and exits 1", async (t) => {
  const f = await harness(t);
  assert.equal(
    await f.run([], async (options) => {
      f.held.lose();
      assert.equal(options.signal?.aborted, true);
      return [];
    }),
    1,
  );
  assert.deepEqual(f.held.releases, [false]);
  assert.deepEqual(f.stderr, ["Triage stopped: the triage lock was lost."]);
});

test("a lost lock that makes a write throw prints the lost text", async (t) => {
  const f = await harness(t);
  assert.equal(
    await f.run([], async () => {
      f.held.lose();
      throw new Error("Control plane: lock-conflict");
    }),
    1,
  );
  assert.deepEqual(f.stderr, ["Triage stopped: the triage lock was lost."]);
});

test("a release warning is printed and the exit code stays 0", async (t) => {
  const f = await harness(t);
  f.held.lock.release = async () => "Cannot release the triage lock: down";
  assert.equal(await f.run([]), 0);
  assert.deepEqual(f.stderr, ["Warning: Cannot release the triage lock: down"]);
});

test("--dry-run takes no lock", async (t) => {
  const f = await harness(t);
  let seen: TriageOptions | undefined;
  assert.equal(
    await f.run(["--dry-run"], async (options) => {
      seen = options;
      return [];
    }),
    0,
  );
  assert.equal(f.holds.length, 0);
  assert.equal(seen?.beforeWrite, undefined);
});

for (const mode of ["labels", "local"] as const) {
  test(`${mode} mode triage takes no lock`, async (t) => {
    const f = await harness(t, mode);
    let ran = false;
    assert.equal(
      await f.run([], async (options) => {
        ran = true;
        assert.equal(options.beforeWrite, undefined);
        return [];
      }),
      0,
    );
    assert.equal(ran, true);
    assert.equal(f.holds.length, 0);
  });
}
