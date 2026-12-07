import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  setupRun,
  spec,
  plan,
  done,
  implement,
} from "../../test-support/run-once-fixture.ts";
import { fakeHuman } from "../../test-support/fake-human.ts";
import type {
  StatusUpdate,
  TrackedIssue,
  WorkflowState,
} from "./workflow-state.ts";
import { acquireLock } from "./lock.ts";

for (const mode of ["draft", "dirty"] as const) {
  test(`implementation ${mode} evidence controls verified outcome and warnings`, async (t) => {
    const c = await setupRun(t, [
      {
        writeFiles: { "left.txt": "local" },
        pullRequest: { draft: mode === "draft", body: "Closes #9" },
        result: done,
      },
    ]);
    await c.seed({ [spec]: "spec", [plan]: "plan" });
    await c.mutate((s) => s.issues[0]!.labels.push("spec-approved"));
    assert.equal(
      (await c.run()).status,
      mode === "draft" ? "stopped" : "completed",
    );
    const issue = c.host.state().issues[0]!;
    assert.ok(
      issue.labels.includes(mode === "draft" ? "needs-info" : "agent-done"),
    );
    assert.match(
      issue.comments[0]!.body,
      mode === "draft" ? /not verified/ : /uncommitted/,
    );
  });
}
for (const mode of ["exit 7", "SIGKILL"] as const) {
  test(`implementation ${mode} after done stops with needsInfo`, async (t) => {
    const c = await setupRun(t, [
      {
        pullRequest: { draft: false, body: "Closes #9" },
        result: done,
        ...(mode === "exit 7" ? { exitCode: 7 } : { killSignal: "SIGKILL" }),
      },
    ]);
    await c.seed({ [spec]: "spec", [plan]: "plan" });
    await c.mutate((s) => s.issues[0]!.labels.push("spec-approved"));
    const outcome = await c.run();
    assert.equal(outcome.status, "stopped");
    if (outcome.status === "stopped") assert.equal(outcome.label, "needsInfo");
    const issue = c.host.state().issues[0]!;
    assert.ok(issue.labels.includes("needs-info"));
    assert.ok(!issue.labels.includes("agent-done"));
    assert.match(
      issue.comments[0]!.body,
      mode === "exit 7"
        ? /Pi exited with code 7 after a done result\./
        : /Pi was stopped by signal SIGKILL after a done result\./,
    );
  });
}
for (const mode of [
  "timeout",
  "invalid",
  "wrong artifact",
  "no plan",
] as const) {
  test(`${mode} stops with actionable evidence and releases the lock`, async (t) => {
    const step =
      mode === "timeout"
        ? { stdout: "waiting", sleepMs: 60000 }
        : mode === "invalid"
          ? { stdout: "prose only" }
          : {
              writeFiles: {
                [mode === "wrong artifact" ? "spec.md" : spec]: "spec",
              },
              commit: "Spec",
              push: true,
              result: done,
            };
    const c = await setupRun(t, [step]);
    if (mode === "timeout") c.config.pi.timeoutMinutes = 0.01;
    if (mode === "no plan") {
      c.config.workflow.specApproval.required = false;
      await c.seed({ [spec]: "old" });
    }
    await c.run();
    const issue = c.host.state().issues[0]!;
    assert.deepEqual(issue.labels, ["needs-info"]);
    assert.match(
      issue.comments[0]!.body,
      mode === "timeout"
        ? /timed out.*|Log:/
        : mode === "invalid"
          ? /without a result block/
          : mode === "no plan"
            ? new RegExp(plan.replaceAll(".", "\\."))
            : /not verified/,
    );
    if (mode === "timeout") {
      assert.match(issue.comments[0]!.body, /\.log/);
      assert.match(
        issue.comments[0]!.body,
        /Run ID: \S+\. The session log is at `[^`]*session-1\.log`/,
      );
      assert.ok(!issue.comments[0]!.body.includes(c.repoRoot));
      const pid = Number(await fs.readFile(join(c.dir, "pi.pid"), "utf8"));
      assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
      assert.equal((await c.records()).result.sessions[0].timedOut, true);
    }
    if (mode === "wrong artifact")
      assert.ok(issue.comments[0]!.body.includes(spec));
    const lock = await acquireLock(c.lockPath);
    await lock.release();
  });
}
test("a worker that ends with a running reviewer names the cause", async (t) => {
  const run = "c4856e0b-4247-4f52-9a9b-cf0f9b326737";
  const at = new Date().toISOString();
  const c = await setupRun(t, [
    {
      stdout: "Awaiting the retained reviewer's completion.",
      sessionEntries: [
        {
          type: "message",
          timestamp: at,
          message: {
            role: "assistant",
            content: [
              {
                type: "toolCall",
                id: "c1",
                name: "subagent",
                arguments: { action: "resume", id: "7afc4d89", async: false },
              },
            ],
          },
        },
        {
          type: "message",
          timestamp: at,
          message: {
            role: "toolResult",
            toolCallId: "c1",
            toolName: "subagent",
            content: [
              {
                type: "text",
                text: "Revived foreground subagent from 7afc4d89.\nAgent: reviewer\n",
              },
            ],
            details: { asyncId: run },
            isError: false,
          },
        },
      ],
    },
  ]);
  await c.seed({ [spec]: "spec", [plan]: "plan" });
  await c.mutate((s) => s.issues[0]!.labels.push("spec-approved"));
  await c.run();
  const issue = c.host.state().issues[0]!;
  assert.ok(issue.labels.includes("needs-info"));
  assert.match(
    issue.comments[0]!.body,
    new RegExp(
      `without a result block, also after a reminder\\. It ended its turn while its reviewer run ${run} was still running\\.`,
    ),
  );
  assert.equal((await c.records()).result.sessions[0].status, "invalid");
});
for (const pid of [999999, process.pid]) {
  test(`unlocked pid ${pid} diagnostics do not block`, async (t) => {
    const c = await setupRun(t, [{ stdout: "no result" }]);
    await fs.mkdir(dirname(c.lockPath), { recursive: true });
    await fs.writeFile(c.lockPath, JSON.stringify({ pid, startedAt: "old" }));
    assert.equal((await c.run()).status, "stopped");
  });
}
for (const empty of [false, true]) {
  test(`held OS lock refuses without mutation (empty diagnostics: ${empty})`, async (t) => {
    const c = await setupRun(t);
    const held = await acquireLock(c.lockPath);
    t.after(() => held.release());
    if (empty) await fs.writeFile(c.lockPath, "");
    const r = await c.run();
    assert.equal(r.status, "refused");
    if (r.status === "refused")
      assert.match(r.reason, /another Run attempt is active/);
    assert.deepEqual(c.host.state().issues[0]!.labels, ["agent-ready"]);
    assert.equal(c.host.state().issues[0]!.comments.length, 0);
  });
}

test("ambiguous branches stop with both branch names", async (t) => {
  const c = await setupRun(t);
  await c.git([
    "push",
    "origin",
    "HEAD:agent/issue-9-a",
    "HEAD:agent/issue-9-b",
  ]);
  await c.run();
  assert.deepEqual(c.host.state().issues[0]!.labels, ["needs-info"]);
  assert.match(
    c.host.state().issues[0]!.comments[0]!.body,
    /agent\/issue-9-a.*agent\/issue-9-b/s,
  );
});
for (const closed of [false, true]) {
  test(`claim loss changes no further labels or comments (closed: ${closed})`, async (t) => {
    const c = await setupRun(t);
    c.host.setLabels = async () => {
      if (closed)
        await c.mutate((s) => {
          s.issues[0]!.state = "closed";
          s.issues[0]!.labels = ["in-progress"];
        });
    };
    assert.deepEqual(await c.run(), { status: "claimed-elsewhere", issue: 9 });
    assert.equal(c.host.state().issues[0]!.comments.length, 0);
    assert.deepEqual(
      c.host.state().issues[0]!.labels,
      closed ? ["in-progress"] : ["agent-ready"],
    );
    const lock = await acquireLock(c.lockPath);
    await lock.release();
  });
}

test("a parent lookup failure stops with needs-info and its message without starting Pi", async (t) => {
  const c = await setupRun(t);
  await c.mutate((s) => {
    s.parentError = "parent boom";
  });
  const result = await c.run();
  assert.equal(result.status, "stopped");
  if (result.status === "stopped") {
    assert.equal(result.label, "needsInfo");
    assert.match(result.summary, /parent boom/);
  }
  await assert.rejects(fs.access(join(c.dir, "pi.pid")), { code: "ENOENT" });
});

test("claimed errors become needs-info and cleanup host errors cannot leak ownership", async (t) => {
  const c = await setupRun(t);
  c.deps.git.fetch = async () => {
    throw new Error("fetch failed");
  };
  await c.run();
  assert.match(c.host.state().issues[0]!.comments[0]!.body, /fetch failed/);
  c.host.commentIssue = async () => {
    throw new Error("comment failed");
  };
  await c.mutate((s) => {
    s.issues[0]!.labels = ["agent-ready"];
  });
  assert.deepEqual(await c.run(), {
    status: "stopped",
    issue: 9,
    label: "needsInfo",
    summary: "fetch failed",
    publicationErrors: ["Comment failed: comment failed"],
  });
  const lock = await acquireLock(c.lockPath);
  await lock.release();
});

test("an aborted signal before the claim returns no-work without a claim", async (t) => {
  const c = await setupRun(t);
  const outcome = await c.run({ signal: AbortSignal.abort() });
  assert.deepEqual(outcome, { status: "no-work" });
  const state = c.host.state();
  assert.deepEqual(state.issues[0]!.comments, []);
  assert.equal(
    state.calls.some((call) => call.startsWith("setLabels")),
    false,
  );
  await assert.rejects(fs.stat(`${c.script}.counter`), { code: "ENOENT" });
});

test("an abort that makes the run throw pauses without publishing", async (t) => {
  const c = await setupRun(t);
  const controller = new AbortController();
  let callsAtAbort = 0;
  c.deps.git.fetch = async () => {
    controller.abort();
    callsAtAbort = c.host.state().calls.length;
    throw new Error("fetch failed");
  };
  // Named, so the first fetch is the run's own and not selection's.
  const outcome = await c.run({ issue: 9, signal: controller.signal });
  assert.deepEqual(outcome, {
    status: "paused",
    issue: 9,
    summary: "Run paused.",
  });
  const later = c.host.state().calls.slice(callsAtAbort);
  assert.equal(
    later.some((call) => /^(setLabels|commentIssue)/.test(call)),
    false,
    later.join(", "),
  );
  const state = c.host.state();
  assert.deepEqual(state.issues[0]!.labels, ["in-progress"]);
  assert.deepEqual(state.issues[0]!.comments, []);
});

test("a done stop still publishes after a late abort", async (t) => {
  const c = await setupRun(t, [implement]);
  await c.seed({ [spec]: "spec", [plan]: "plan" });
  const controller = new AbortController();
  const unpushed = c.deps.git.unpushedCommits.bind(c.deps.git);
  c.deps.git.unpushedCommits = async (...args) => {
    controller.abort();
    return unpushed(...args);
  };
  const outcome = await c.run({ signal: controller.signal });
  assert.equal(outcome.status, "completed");
  assert.ok(c.host.state().issues[0]!.labels.includes("agent-done"));
});

test("revision result still requires a verified done result", async (t) => {
  const c = await setupRun(t, [
    { result: { status: "needs-input", summary: "Which login?" } },
  ]);
  await c.seed({ [spec]: "spec" });
  await c.run();
  assert.deepEqual(c.host.state().issues[0]!.labels, ["needs-info"]);
  assert.match(c.host.state().issues[0]!.comments[0]!.body, /Which login/);
  assert.equal((await c.records()).result.sessions.length, 1);
});

test("dry-run ambiguous branches does not claim or start Pi", async (t) => {
  const c = await setupRun(t);
  await c.git([
    "push",
    "origin",
    "HEAD:agent/issue-9-a",
    "HEAD:agent/issue-9-b",
  ]);
  assert.deepEqual(await c.run({ dryRun: true }), {
    status: "dry-run",
    issue: 9,
    derived: "ambiguous-branches",
  });
  assert.deepEqual(c.host.state().issues[0]!.labels, ["agent-ready"]);
  await assert.rejects(fs.stat(c.lockPath), { code: "ENOENT" });
});

test("a completion comment failure keeps the verified completed outcome", async (t) => {
  const c = await setupRun(t);
  await c.seed({ [spec]: "spec" });
  await c.mutate((s) =>
    s.pullRequests.push({
      number: 1,
      url: "https://example.invalid/1",
      state: "merged",
      draft: false,
      body: "Closes #9",
      headRepository: "fixture/repo",
      headBranch: "agent/issue-9-add-login",
      baseBranch: "main",
    }),
  );
  c.host.commentIssue = async () => {
    throw new Error("comment failed");
  };
  const outcome = await c.run();
  assert.deepEqual(outcome, {
    status: "completed",
    issue: 9,
    publicationErrors: ["Comment failed: comment failed"],
  });
  assert.deepEqual(c.host.state().issues[0]!.labels, ["agent-done"]);
  assert.deepEqual((await c.records()).result.outcome, outcome);
  assert.match(c.output.join("\n"), /Already merged/);
  assert.match(c.output.join("\n"), /Comment failed: comment failed/);
});

for (const site of ["release labels", "comment"] as const) {
  test(`finalization ${site} error is recorded without retry and retains the lock inode`, async (t) => {
    const c = await setupRun(t);
    c.config.workflow.specApproval.required = true;
    await c.seed({ [spec]: "spec" }, "agent/issue-9--spec");
    await c.mutate((s) => {
      s.pullRequests.push({
        number: 1,
        url: "https://example.invalid/1",
        state: "open",
        draft: false,
        body: "Refs #9",
        headRepository: "fixture/repo",
        headBranch: "agent/issue-9--spec",
        baseBranch: "main",
      });
    });
    await c.mutate((s) => {
      s.issues[0]!.labels = [];
    });
    let swaps = 0;
    let comments = 0;
    const setLabels = c.host.setLabels.bind(c.host);
    c.host.setLabels = async (n, add, remove) => {
      swaps++;
      if (swaps === 2 && site === "release labels")
        throw new Error("release labels failed");
      await setLabels(n, add, remove);
    };
    c.host.commentIssue = async () => {
      comments++;
      throw new Error("comment failed");
    };
    const outcome = await c.run({ issue: 9 });
    assert.equal(outcome.status, "stopped");
    if (outcome.status === "stopped") {
      assert.equal(outcome.label, "inProgress");
      assert.match(outcome.summary, /Waiting for it to be merged/);
      assert.ok(!outcome.summary.includes("failed"));
      assert.deepEqual(
        outcome.publicationErrors,
        site === "release labels"
          ? ["Label update failed: release labels failed"]
          : ["Comment failed: comment failed"],
      );
    }
    assert.equal(swaps, 2);
    assert.equal(comments, site === "release labels" ? 0 : 1);
    assert.deepEqual((await c.records()).result.outcome, outcome);
    assert.match(c.output.join("\n"), new RegExp(`${site} failed`));
    const inode = (await fs.stat(c.lockPath)).ino;
    const lock = await acquireLock(c.lockPath);
    await lock.release();
    assert.equal((await fs.stat(c.lockPath)).ino, inode);
    assert.equal(await fs.readFile(c.lockPath, "utf8"), "");
  });
}

test("a result-record write failure still closes the permanent lock handle", async (t) => {
  const c = await setupRun(t);
  c.deps.git.fetch = async () => {
    const root = dirname(c.lockPath);
    const runId = (await fs.readdir(root)).find((name) => name !== "lock")!;
    await fs.mkdir(join(root, runId, "result.json"));
    throw new Error("fetch failed");
  };
  await assert.rejects(c.run(), { code: "EISDIR" });
  const inode = (await fs.stat(c.lockPath)).ino;
  const lock = await acquireLock(c.lockPath);
  await lock.release();
  assert.equal((await fs.stat(c.lockPath)).ino, inode);
});

// WorkflowState receives questions only for successful needs-input observations,
// never for a timeout/abort that happened to emit a valid result first.
for (const mode of [
  "question",
  "nonzero question",
  "timeout",
  "abort",
  "human",
  "failed",
] as const) {
  test(`workflow question policy: ${mode}`, async (t) => {
    const result = {
      status: mode === "failed" ? "failed" : "needs-input",
      summary: "Which provider?",
    };
    const body = `\`\`\`json\n${JSON.stringify(result)}\n\`\`\``;
    const c = await setupRun(t, [
      {
        stdout: body,
        ...(mode === "timeout" || mode === "abort" ? { sleepMs: 60_000 } : {}),
        exitCode: mode === "nonzero question" ? 1 : 0,
      },
    ]);
    await c.seed({ [spec]: "spec", [plan]: "plan" });
    const tracked: TrackedIssue = {
      ...c.host.state().issues[0]!,
      labels: [],
      comments: [],
      status: "ready",
    };
    const updates: StatusUpdate[] = [];
    const workflow: WorkflowState = {
      async sync() {},
      async openIssues() {
        return [structuredClone(tracked)];
      },
      async issue() {
        return structuredClone(tracked);
      },
      async setStatus(_n, update) {
        updates.push(update);
        tracked.status = update.status;
        return [];
      },
    };
    const bypass = async (): Promise<never> => {
      throw new Error("WorkflowState bypassed");
    };
    c.host.listOpenIssues = bypass;
    c.host.viewIssue = bypass;
    c.host.setLabels = bypass;
    c.host.commentIssue = bypass;
    if (mode === "timeout") c.config.pi.timeoutMinutes = 0.01;
    const controller = new AbortController();
    const running = c.run(
      { signal: controller.signal },
      { workflow, ...(mode === "human" ? { human: fakeHuman(c) } : {}) },
    );
    if (mode === "abort") {
      // Abort only after the valid result reached the actual session log.
      const root = dirname(c.lockPath);
      const deadline = Date.now() + 10_000;
      while (true) {
        if (Date.now() > deadline) {
          controller.abort();
          throw new Error("Pi did not emit the result before the deadline");
        }
        const entries = await fs.readdir(root).catch(() => []);
        const run = entries.find((entry) => entry !== "lock");
        const log = run
          ? await fs.readFile(join(root, run, "pi.log"), "utf8").catch(() => "")
          : "";
        if (log.includes("Which provider?")) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      controller.abort();
    }
    const outcome = await running;
    if (mode === "abort") {
      // An aborted unattended run pauses: it publishes nothing after the claim.
      assert.equal(outcome.status, "paused");
      assert.equal(updates.length, 1);
      assert.equal(updates[0]!.status, "inProgress");
      const { result } = await c.records();
      assert.equal(result.outcome.status, "paused");
      assert.equal(result.progress.outcome.label, "inProgress");
      return;
    }
    assert.equal(outcome.status, "stopped");
    if (outcome.status === "stopped") assert.equal(outcome.label, "needsInfo");
    assert.equal(updates.length, 2);
    assert.equal(updates[0]!.status, "inProgress");
    assert.equal(updates[0]!.runId, (await c.records()).result.runId);
    assert.equal(updates[1]!.status, "needsInfo");
    assert.equal(
      updates[1]!.question,
      mode === "question" || mode === "nonzero question"
        ? "Which provider?"
        : undefined,
    );
    assert.match(updates[1]!.summary!, /Which provider/);
    assert.equal(updates[1]!.runId, updates[0]!.runId);
  });
}
test("a phase that ends with a Provider failure names it", async (t) => {
  const errorMessage =
    "Your authentication token has expired. Please try refreshing it.";
  const c = await setupRun(t, [
    {
      stdout: "",
      stopReason: "error",
      errorMessage,
      exitCode: 1,
      sessionEntries: [
        {
          type: "message",
          timestamp: new Date().toISOString(),
          message: {
            role: "assistant",
            content: [],
            stopReason: "error",
            errorMessage,
          },
        },
      ],
    },
  ]);
  await c.seed({ [spec]: "spec", [plan]: "plan" });
  await c.mutate((s) => s.issues[0]!.labels.push("spec-approved"));
  await c.run();
  const issue = c.host.state().issues[0]!;
  assert.ok(issue.labels.includes("needs-info"));
  const body = issue.comments[0]!.body;
  assert.ok(
    body.includes(
      "The model request failed: the provider refused the sign-in. Run patchmill auth in the repository, then run patchmill run-once --issue 9.",
    ),
    body,
  );
  assert.match(body, /The session log is at /);
  assert.match(body, /Exit code:/);
  assert.doesNotMatch(body, /authentication token/);
  assert.ok(
    c.output
      .join("\n")
      .includes(
        "The model request failed: Your authentication token has expired.",
      ),
  );
});

test("an unattended draft that closes the issue is done with draft implementation", async (t) => {
  const c = await setupRun(t, [
    { ...implement, pullRequest: { draft: true, body: "Closes #9" } },
  ]);
  c.config.draftPullRequests.implementation = true;
  await c.seed({ [spec]: "spec", [plan]: "plan" });
  assert.equal((await c.run({ issue: 9 })).status, "completed");
  assert.ok(c.host.state().issues[0]!.labels.includes("agent-done"));
  assert.equal(c.host.state().pullRequests[0]!.draft, true);
});
