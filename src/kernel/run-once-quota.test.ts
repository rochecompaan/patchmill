import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fakeHuman } from "../../test-support/fake-human.ts";
import {
  implement,
  plan,
  setupRun,
  spec,
} from "../../test-support/run-once-fixture.ts";
import { sumSessionUsage } from "./pi-cost.ts";

const LIMIT = "You have hit your ChatGPT usage limit. Try again in ~5 min.";
const REASON =
  "The model request failed: the provider's usage limit is reached. Run patchmill run-once --issue 9 after the limit resets.";

const quotaStep = (errorMessage = LIMIT) => ({
  stdout: "",
  stopReason: "error",
  errorMessage,
  exitCode: 1,
  sessionEntries: [
    {
      type: "message",
      timestamp: "2026-10-15T10:00:00.000Z",
      message: {
        role: "assistant",
        content: [],
        stopReason: "error",
        errorMessage,
      },
    },
  ],
});

async function setup(t: TestContext, steps: unknown[]) {
  const c = await setupRun(t, steps);
  await c.seed({ [spec]: "spec", [plan]: "plan" });
  await c.mutate((s) => s.issues[0]!.labels.push("spec-approved"));
  const clock = new Date(2026, 9, 15, 12);
  c.deps.now = () => new Date(clock);
  c.deps.sleep = async (ms) => {
    clock.setTime(clock.getTime() + ms);
  };
  return c;
}

test("an unattended run continues after the reset", async (t) => {
  const c = await setup(t, [quotaStep(), implement]);
  assert.equal((await c.run()).status, "completed");
  const { dir, result } = await c.records();
  assert.equal(result.sessions.length, 1);
  const sessionFile = join(dir, "sessions/1/fake.jsonl");
  const args = (await fs.readFile(`${c.script}.args.log`, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as string[]);
  assert.equal(args.length, 2);
  assert.ok(!args[0]!.includes("--session"));
  assert.equal(args[1]![args[1]!.indexOf("--session") + 1], sessionFile);
  assert.match(await fs.readFile(sessionFile, "utf8"), /ChatGPT usage limit/);
  assert.equal(
    (await sumSessionUsage(join(dir, "sessions")))?.outputTokens,
    40,
  );
  const history = await fs.readFile(join(dir, "history.jsonl"), "utf8");
  assert.match(
    history,
    /The model provider's usage limit is reached\. Patchmill waits until 12:06 and then continues the same session\./,
  );
});

test("a limit without a reset time stops at Needs Info", async (t) => {
  const message = "Codex error: The usage limit has been reached";
  const c = await setup(t, [quotaStep(message)]);
  const outcome = await c.run();
  assert.equal(outcome.status, "stopped");
  if (outcome.status !== "stopped") return;
  assert.equal(outcome.label, "needsInfo");
  assert.ok(outcome.summary.includes(REASON), outcome.summary);
  assert.ok(!outcome.summary.includes("Codex error"));
});

test("a stop signal during the wait pauses the run", async (t) => {
  const c = await setup(t, [quotaStep()]);
  const stop = new AbortController();
  const outcome = await c.run(
    { signal: stop.signal },
    { sleep: async () => stop.abort() },
  );
  assert.equal(outcome.status, "paused");
  const { labels, comments } = c.host.state().issues[0]!;
  assert.ok(labels.includes("in-progress"));
  assert.equal(comments.length, 0);
});

test("a failed continuation keeps the usage limit as its reason", async (t) => {
  const c = await setup(t, [quotaStep()]);
  const human = fakeHuman(c);
  human.resumeImplementation = async (launch) => {
    await fs.appendFile(
      join(launch.sessionDir, "fake.jsonl"),
      `${JSON.stringify({
        type: "message",
        timestamp: "2026-10-15T10:06:00.000Z",
        message: { role: "assistant", content: [], stopReason: "stop" },
      })}\n`,
    );
    throw new Error("disk full");
  };
  const outcome = await c.run({}, { human });
  assert.equal(outcome.status, "stopped");
  if (outcome.status !== "stopped") return;
  assert.equal(outcome.label, "needsInfo");
  assert.ok(outcome.summary.includes(REASON), outcome.summary);
  assert.ok(!outcome.summary.includes("disk full"));
  assert.ok(
    c.output.join("\n").includes("The session could not continue: disk full"),
  );
});

test("an interactive run resumes the worker", async (t) => {
  const c = await setup(t, [quotaStep(), implement]);
  const human = fakeHuman(c);
  await c.run({}, { human });
  const calls = human.calls.map((call) =>
    call.replace(/^resume:.*/s, "resume"),
  );
  const from = calls.indexOf("quota-wait");
  assert.deepEqual(calls.slice(from, from + 2), ["quota-wait", "resume"]);
  assert.ok(calls.indexOf("wait:review") > from + 1, calls.join("\n"));
});
