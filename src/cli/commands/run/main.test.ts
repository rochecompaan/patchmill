import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { CONFIG_FILE } from "../../../config/config.ts";
import {
  LifetimeLockHeldError,
  type LifetimeLock,
} from "../../../kernel/runner/lifetime-lock.ts";
import type {
  RunnerShellInput,
  RunnerShellResult,
} from "../../../kernel/runner/shell.ts";
import { stateTrackingMode } from "../../../kernel/state-tracking-mode.ts";
import { openCloneLocalLedger } from "../../../ledger/clone-local.ts";
import type { CommandRunner } from "../../../process/command.ts";
import type { EventLedger } from "../../../ledger/types.ts";
import type { createUsageRecorder } from "../../../usage/recorder.ts";
import { main } from "./main.ts";

type RecorderInput = Parameters<typeof createUsageRecorder>[0];

const gh: CommandRunner = async () => ({ code: 0, stdout: "", stderr: "" });

async function harness(t: TestContext, config: object = {}) {
  const root = await mkdtemp(join(tmpdir(), "patchmill-run-cli-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, CONFIG_FILE), JSON.stringify(config));
  const stdout: string[] = [];
  const stderr: string[] = [];
  let releases = 0;
  let lockRequests = 0;
  const order: string[] = [];
  const ledgerPath = join(root, "ledger.sqlite");
  const lock: LifetimeLock = {
    path: join(root, ".git/patchmill/run.lock"),
    record: {
      instanceId: "i-1",
      pid: process.pid,
      processStart: null,
      host: "h",
      repository: root,
      startedAt: "2026-11-21T12:00:00.000Z",
    },
    release: async () => {
      releases += 1;
      order.push("release");
    },
  };
  let shellInput: RunnerShellInput | undefined;
  const options = {
    repoRoot: root,
    runner: gh,
    env: {} as NodeJS.ProcessEnv,
    output: {
      stdout: (s: string) => stdout.push(s),
      stderr: (s: string) => stderr.push(s),
    },
    acquireLifetimeLock: async () => {
      lockRequests += 1;
      return lock;
    },
    runRunnerShell: async (input: RunnerShellInput) => {
      shellInput = input;
      return { kind: "stopped" } as RunnerShellResult;
    },
    openEventLedger: async (input: {
      now: () => Date;
      onCreate?: (created: { path: string; ledgerId: string }) => void;
    }) => {
      const ledger = await openCloneLocalLedger({
        path: ledgerPath,
        now: input.now,
        ...(input.onCreate ? { onCreate: input.onCreate } : {}),
      });
      return {
        ledgerId: ledger.ledgerId,
        append: (events) => ledger.append(events),
        readAfter: (position, options) => ledger.readAfter(position, options),
        summary: () => ledger.summary(),
        close: async () => {
          order.push("close");
          await ledger.close();
        },
      } satisfies EventLedger;
    },
  };
  return {
    root,
    stdout,
    stderr,
    options,
    releases: () => releases,
    order,
    ledgerPath,
    lockRequests: () => lockRequests,
    shellInput: () => shellInput!,
  };
}

test("help prints usage without configuration", async () => {
  const stdout: string[] = [];
  const code = await main(["--help"], {
    repoRoot: "/nonexistent",
    output: { stdout: (s) => stdout.push(s), stderr: () => {} },
  });
  assert.equal(code, 0);
  assert.match(stdout.join("\n"), /Usage: patchmill run/);
});

test("unknown arguments exit 1", async (t) => {
  const h = await harness(t);
  assert.equal(await main(["--bogus"], h.options), 1);
  assert.equal(h.lockRequests(), 0);
  assert.match(h.stderr.join("\n"), /Unknown argument: --bogus/);
});

test("label mode refuses --runner and PATCHMILL_RUNNER", async (t) => {
  const h = await harness(t);
  assert.equal(await main(["--runner", "a"], h.options), 1);
  assert.equal(
    await main([], { ...h.options, env: { PATCHMILL_RUNNER: "a" } }),
    1,
  );
  assert.deepEqual(h.stderr, [
    "--runner works only in control-plane mode.",
    "PATCHMILL_RUNNER works only in control-plane mode.",
  ]);
  assert.equal(h.lockRequests(), 0);
});

/** A control-plane harness whose mode records what it builds. */
async function controlPlane(t: TestContext) {
  const h = await harness(t, { workflow: { stateTracking: "control-plane" } });
  const seen: { workSource?: string; gate?: boolean } = {};
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { openEventLedger, ...rest } = h.options;
  const options = {
    ...rest,
    stateTrackingMode: (config: Parameters<typeof stateTrackingMode>[0]) => {
      const mode = stateTrackingMode(config);
      if (!mode.run.allowed) throw new Error("refused");
      const run = mode.run;
      return {
        ...mode,
        run: {
          ...run,
          createWorkSource: (input: { runnerName?: string }) => {
            seen.workSource = input.runnerName ?? "";
            return { pass: async () => ({ kind: "worked" as const }) };
          },
          createTriageGate: (input: {
            intervalMs: number;
            now: () => Date;
          }) => {
            seen.gate = true;
            return run.createTriageGate(input);
          },
        },
      };
    },
  };
  return { ...h, options, seen };
}

test("control-plane mode without a runner name exits 1", async (t) => {
  const h = await controlPlane(t);
  assert.equal(await main([], h.options), 1);
  assert.deepEqual(h.stderr, [
    "patchmill run needs a runner name: use --runner <name> or PATCHMILL_RUNNER.",
  ]);
  assert.equal(h.lockRequests(), 0);
});

test("control-plane mode refuses an invalid runner name", async (t) => {
  const h = await controlPlane(t);
  assert.equal(await main(["--runner", "a b"], h.options), 1);
  assert.match(h.stderr.join("\n"), /Invalid runner name: a b/);
  assert.equal(h.lockRequests(), 0);
});

test("--runner wins over PATCHMILL_RUNNER, and control-plane mode opens no ledger", async (t) => {
  const h = await controlPlane(t);
  const code = await main(["--runner", "local-0"], {
    ...h.options,
    env: { PATCHMILL_RUNNER: "other" },
  });
  assert.equal(code, 0);
  assert.deepEqual(h.seen, { workSource: "local-0", gate: true });
  assert.ok(h.stderr.some((line) => line.includes("runner local-0")));
  assert.equal(
    h.stderr.some((line) => line.includes("Event ledger")),
    false,
  );
  assert.equal(h.releases(), 1);
  assert.equal(await h.shellInput().triageGate.tryGrant(), undefined);
});

test("PATCHMILL_RUNNER names the runner without --runner", async (t) => {
  const h = await controlPlane(t);
  const code = await main([], {
    ...h.options,
    env: { PATCHMILL_RUNNER: "from-env" },
  });
  assert.equal(code, 0);
  assert.equal(h.seen.workSource, "from-env");
});

test("a refused mode exits 1 before the lock", async (t) => {
  const h = await harness(t);
  const reason = "patchmill run does not work here.";
  const code = await main([], {
    ...h.options,
    stateTrackingMode: (config) => ({
      ...stateTrackingMode(config),
      run: { allowed: false, reason },
    }),
  });
  assert.equal(code, 1);
  assert.ok(h.stderr.join("\n").includes(reason));
  assert.equal(h.lockRequests(), 0);
});

test("a failed host check exits 1 before the lock", async (t) => {
  const h = await harness(t);
  const code = await main([], {
    ...h.options,
    runner: async () => ({ code: 1, stdout: "", stderr: "no gh" }),
  });
  assert.equal(code, 1);
  assert.equal(h.lockRequests(), 0);
});

test("a Selection skill gets one deprecation warning", async (t) => {
  const h = await harness(t, { skills: { selection: "skills/selection" } });
  assert.equal(await main([], h.options), 0);
  assert.deepEqual(
    h.stderr.filter((line) => line.includes("skills.selection")),
    [
      "Warning: skills.selection is deprecated and will be removed in a later release. Use selectionHook instead.",
    ],
  );
});

test("a live lock owner exits 2", async (t) => {
  const h = await harness(t);
  const code = await main([], {
    ...h.options,
    acquireLifetimeLock: async () => {
      throw new LifetimeLockHeldError("/x/run.lock", {
        ...(await h.options.acquireLifetimeLock()).record,
        pid: 4242,
      });
    },
  });
  assert.equal(code, 2);
  assert.match(h.stderr.join("\n"), /pid 4242/);
});

test("a clean stop exits 0 and releases the lock", async (t) => {
  const h = await harness(t);
  assert.equal(await main([], h.options), 0);
  assert.equal(h.releases(), 1);
});

test("a fatal pass exits 1 and releases the lock", async (t) => {
  const h = await harness(t);
  const code = await main([], {
    ...h.options,
    runRunnerShell: async () => ({ kind: "fatal", reason: "x conflict" }),
  });
  assert.equal(code, 1);
  assert.match(h.stderr.join("\n"), /x conflict/);
  assert.equal(h.releases(), 1);
});

test("a shell throw exits 1 and releases the lock", async (t) => {
  const h = await harness(t);
  const code = await main([], {
    ...h.options,
    runRunnerShell: async () => {
      throw new Error("boom");
    },
  });
  assert.equal(code, 1);
  assert.equal(h.releases(), 1);
});

test("the shell receives the configured backoff and a local work source", async (t) => {
  const h = await harness(t, { run: { idleBackoff: { initialSeconds: 7 } } });
  let passed: AbortSignal | undefined;
  assert.equal(
    await main([], {
      ...h.options,
      runOneIssue: async (_config, _deps, options) => {
        passed = options.signal;
        return { status: "no-work" };
      },
    }),
    0,
  );
  const input = h.shellInput();
  assert.equal(input.backoff.idle.initialSeconds, 7);
  assert.equal(input.backoff.error.initialSeconds, 30);
  const signal = new AbortController().signal;
  assert.deepEqual(await input.workSource.pass(signal), {
    kind: "idle",
    reason: "no eligible issue",
  });
  assert.equal(passed, signal);
});

test("the configured triage interval reaches the gate", async (t) => {
  const h = await harness(t, { run: { triageIntervalMinutes: 5 } });
  let time = new Date(2026, 10, 21, 12).getTime();
  const start = time;
  await main([], { ...h.options, now: () => new Date(time) });
  const gate = h.shellInput().triageGate;
  assert.ok(await gate.tryGrant());
  time = start + 4 * 60_000;
  assert.equal(await gate.tryGrant(), undefined);
  time = start + 5 * 60_000;
  assert.ok(await gate.tryGrant());
});

test("the shell's triage calls runTriage with the grant's beforeWrite", async (t) => {
  const h = await harness(t);
  let received: { beforeWrite?: unknown; signal?: AbortSignal } | undefined;
  await main([], {
    ...h.options,
    runTriage: async (_config, _deps, options) => {
      received = options;
      return [];
    },
  });
  const beforeWrite = async () => {};
  const signal = new AbortController().signal;
  await h.shellInput().triage({ beforeWrite, release: async () => {} }, signal);
  assert.equal(received?.beforeWrite, beforeWrite);
  assert.equal(received?.signal, signal);
});

for (const name of ["SIGINT", "SIGTERM"] as const) {
  test(`${name}: the first signal aborts and a second forces exit 1`, async (t) => {
    const h = await harness(t);
    const before = process.listeners(name);
    const exits: number[] = [];
    const code = await main([], {
      ...h.options,
      exit: (code) => exits.push(code),
      runRunnerShell: async (input) => {
        assert.equal(input.signal.aborted, false);
        process.emit(name, name);
        assert.equal(input.signal.aborted, true);
        assert.deepEqual(exits, []);
        process.emit(name, name);
        assert.deepEqual(exits, [1]);
        return { kind: "stopped" };
      },
    });
    assert.equal(code, 0);
    assert.match(h.stderr.join("\n"), /forced exit/);
    assert.deepEqual(process.listeners(name), before);
  });
}

test("a corrupt ledger exits 1 before the shell and releases the lock", async (t) => {
  const h = await harness(t);
  await writeFile(h.ledgerPath, "not a ledger\n");
  let shellCalls = 0;
  const code = await main([], {
    ...h.options,
    runRunnerShell: async () => {
      shellCalls += 1;
      return { kind: "stopped" };
    },
  });
  assert.equal(code, 1);
  assert.equal(shellCalls, 0);
  assert.equal(h.releases(), 1);
  assert.match(
    h.stderr.join("\n"),
    /cannot use the Event ledger .*ledger\.sqlite: .*Move the file aside/,
  );
  assert.equal(await readFile(h.ledgerPath, "utf8"), "not a ledger\n");
});

test("an unsupported ledger asks for a newer Patchmill", async (t) => {
  const h = await harness(t);
  await (
    await openCloneLocalLedger({ path: h.ledgerPath, now: () => new Date() })
  ).close();
  const db = new DatabaseSync(h.ledgerPath);
  db.exec("PRAGMA user_version = 99");
  db.close();
  assert.equal(await main([], h.options), 1);
  assert.equal(h.releases(), 1);
  assert.ok(
    h.stderr.some((line) =>
      /cannot use the Event ledger .*ledger\.sqlite: .*Use a newer Patchmill\.$/.test(
        line,
      ),
    ),
    h.stderr.join("\n"),
  );
});

test("a new ledger is announced", async (t) => {
  const h = await harness(t);
  const created =
    /^patchmill run: created a new Event ledger .*ledger\.sqlite \(ledger [0-9a-f-]+\)$/;
  assert.equal(await main([], h.options), 0);
  assert.equal(h.stderr.filter((line) => created.test(line)).length, 1);
  h.stderr.length = 0;
  assert.equal(await main([], h.options), 0);
  assert.equal(h.stderr.filter((line) => created.test(line)).length, 0);
});

test("a clean stop closes the ledger before the lock is released", async (t) => {
  const h = await harness(t);
  assert.equal(await main([], h.options), 0);
  assert.deepEqual(h.order, ["close", "release"]);
});

/** A fake usage recorder that records its input and its calls. */
function fakeRecorder(order: string[]) {
  const made: RecorderInput[] = [];
  const ended: string[] = [];
  return {
    made,
    ended,
    createUsageRecorder: (input: RecorderInput) => {
      made.push(input);
      return {
        async catchUp() {
          order.push("catchUp");
        },
        async sourceEnded(dir: string) {
          ended.push(dir);
        },
      };
    },
  };
}

test("with a ledger, usage is caught up before the shell and reaches the runs", async (t) => {
  const h = await harness(t);
  const fake = fakeRecorder(h.order);
  let runUsage: unknown;
  let triageUsage: unknown;
  const code = await main([], {
    ...h.options,
    createUsageRecorder: fake.createUsageRecorder,
    runOneIssue: async (_config, deps) => {
      runUsage = deps.usage;
      return { status: "no-work" };
    },
    runTriage: async (_config, deps) => {
      triageUsage = deps.usage;
      return [];
    },
    runRunnerShell: async (input) => {
      h.order.push("shell");
      await input.workSource.pass(new AbortController().signal);
      await input.triage(
        { release: async () => {} },
        new AbortController().signal,
      );
      return { kind: "stopped" };
    },
  });
  assert.equal(code, 0);
  assert.deepEqual(h.order.slice(0, 2), ["catchUp", "shell"]);
  assert.equal(fake.made.length, 1);
  const input = fake.made[0]!;
  assert.deepEqual(input.runner, { name: "h", instanceId: "i-1" });
  assert.equal(input.host, "h");
  assert.equal(input.runsDir, join(h.root, ".patchmill/runs"));
  assert.ok(runUsage);
  assert.equal(triageUsage, runUsage);
  const usage = runUsage as {
    beforeSelection(): Promise<void>;
    sourceEnded(dir: string): Promise<void>;
  };
  await usage.beforeSelection();
  assert.equal(h.order.filter((entry) => entry === "catchUp").length, 2);
  await usage.sourceEnded("/x");
  assert.deepEqual(fake.ended, ["/x"]);
});

test("without a ledger, no usage recorder is made", async (t) => {
  const h = await controlPlane(t);
  const fake = fakeRecorder(h.order);
  const code = await main(["--runner", "local-0"], {
    ...h.options,
    createUsageRecorder: fake.createUsageRecorder,
  });
  assert.equal(code, 0);
  assert.deepEqual(fake.made, []);
});
