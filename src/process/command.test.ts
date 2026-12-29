import assert from "node:assert/strict";
import { test } from "node:test";
import { CommandFailedError, runCommand } from "./command.ts";

test("runCommand preserves stdout and a non-zero exit code", async () => {
  assert.deepEqual(
    await runCommand(process.execPath, [
      "-e",
      "process.stdout.write('hi'); process.exit(3)",
    ]),
    { code: 3, stdout: "hi", stderr: "" },
  );
});

test("runCommand delivers stdin", async () => {
  const result = await runCommand(
    process.execPath,
    ["-e", "process.stdin.pipe(process.stdout)"],
    { stdin: "abc" },
  );
  assert.deepEqual(result, { code: 0, stdout: "abc", stderr: "" });
});

test("runCommand passes cwd", async () => {
  const result = await runCommand(
    process.execPath,
    ["-e", "process.stdout.write(process.cwd())"],
    { cwd: "/" },
  );
  assert.equal(result.stdout, "/");
});

test("runCommand passes the supplied environment", async () => {
  const result = await runCommand(
    process.execPath,
    ["-e", "process.stdout.write(process.env.PATCHMILL_PROBE)"],
    { env: { ...process.env, PATCHMILL_PROBE: "1" } },
  );
  assert.equal(result.stdout, "1");
});

test("runCommand resolves with diagnostics when a binary cannot start", async () => {
  const result = await runCommand("patchmill-no-such-binary-xyz", []);
  assert.equal(result.code, -1);
  assert.match(result.stderr, /ENOENT/);
});

test("runCommand reports abort even when the child handles SIGTERM and exits zero", async () => {
  const controller = new AbortController();
  const reportOnSignal = process.report.reportOnSignal;
  process.report.reportOnSignal = false;
  const abort = () => controller.abort();
  process.once("SIGUSR2", abort);
  try {
    const result = await runCommand(
      process.execPath,
      [
        "-e",
        'process.on("SIGTERM", () => process.exit(0)); process.kill(process.ppid, "SIGUSR2"); setInterval(() => {}, 1000)',
      ],
      { signal: controller.signal },
    );
    assert.equal(result.code, -1);
    assert.match(result.stderr, /aborted/i);
  } finally {
    process.removeListener("SIGUSR2", abort);
    process.report.reportOnSignal = reportOnSignal;
  }
});

test("runCommand resolves synchronous spawn failures with diagnostics", async () => {
  const result = await runCommand(process.execPath, ["-e", "1", "a\u0000b"]);
  assert.equal(result.code, -1);
  assert.match(result.stderr, /null bytes/);
});

test("CommandFailedError exposes command context and trimmed diagnostics", () => {
  const error = new CommandFailedError("gh", ["auth", "status"], {
    code: 1,
    stdout: "",
    stderr: "not logged in\n",
  });
  assert.equal(error.name, "CommandFailedError");
  assert.equal(
    error.message,
    "gh auth status exited with code 1: not logged in",
  );
  assert.equal(error.command, "gh");
  assert.deepEqual(error.args, ["auth", "status"]);
  assert.equal(error.result.code, 1);
});

test("outputLimit keeps the start of each stream and the exit code", async () => {
  assert.deepEqual(
    await runCommand(
      "bash",
      ["-c", "head -c 300000 /dev/zero; head -c 300000 /dev/zero >&2; exit 4"],
      { outputLimit: 5 },
    ),
    { code: 4, stdout: "\0".repeat(5), stderr: "\0".repeat(5) },
  );
});

test("processGroup abort kills a grandchild", async () => {
  const started = Date.now();
  const result = await runCommand("bash", ["-c", "sleep 30 & wait"], {
    processGroup: true,
    signal: AbortSignal.timeout(200),
  });
  assert.equal(result.code, -1);
  assert.ok(Date.now() - started < 5000, "the grandchild held the call open");
});

test("processGroup with an aborted signal kills at once", async () => {
  const started = Date.now();
  const result = await runCommand("bash", ["-c", "sleep 30 & wait"], {
    processGroup: true,
    signal: AbortSignal.abort(),
  });
  assert.equal(result.code, -1);
  assert.ok(Date.now() - started < 5000);
});

test("processGroup keeps the output and exit code of a normal run", async () => {
  const result = await runCommand(
    "bash",
    ["-c", "echo out; echo err >&2; exit 4"],
    {
      processGroup: true,
      signal: new AbortController().signal,
    },
  );
  assert.deepEqual(result, { code: 4, stdout: "out\n", stderr: "err\n" });
});

test("processGroup keeps a real exit code when the abort comes after the exit", async () => {
  const controller = new AbortController();
  const pending = runCommand("bash", ["-c", "exit 2"], {
    processGroup: true,
    signal: controller.signal,
  });
  // Block the event loop while the child exits, so the abort is seen first.
  const until = Date.now() + 300;
  while (Date.now() < until);
  controller.abort();
  assert.equal((await pending).code, 2);
});

test("processGroup abort does not wait for a child in another process group", async () => {
  const started = Date.now();
  // Job control puts the sleep in its own group, so the group kill misses it
  // while it still holds the output pipes.
  const result = await runCommand("bash", ["-c", "set -m; sleep 6 & wait"], {
    processGroup: true,
    signal: AbortSignal.timeout(200),
  });
  assert.equal(result.code, -1);
  assert.ok(Date.now() - started < 4000, "the other group held the call open");
});
