import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  CONFIG_FILE,
  ConfigError,
  DEFAULT_CONFIG,
  loadConfig,
  parseConfig,
  trustedAuthors,
} from "./config.ts";

test("retired blocked configuration is accepted as a string but never retained", () => {
  assert.equal(
    "blocked" in parseConfig({ labels: { blocked: "old" } }).labels,
    false,
  );
  assert.throws(() => parseConfig({ labels: { blocked: false } }), ConfigError);
});

test("stateTracking defaults to labels and accepts local", () => {
  assert.equal(parseConfig({}).workflow.stateTracking, "labels");
  assert.equal(
    parseConfig({ workflow: { stateTracking: "local" } }).workflow
      .stateTracking,
    "local",
  );
});
test("retro defaults to off with the managed retro skill", () => {
  const config = parseConfig({});
  assert.equal(config.retro.unattended, "off");
  assert.equal(config.skills.retro, ".patchmill/skills/patchmill-retro");
});
test("retro.unattended accepts the three modes and rejects others", () => {
  for (const mode of ["off", "findings-only", "file-issues"] as const)
    assert.equal(
      parseConfig({ retro: { unattended: mode } }).retro.unattended,
      mode,
    );
  assert.throws(
    () => parseConfig({ retro: { unattended: "on" } }),
    /Invalid value for retro.unattended/,
  );
});
test("stateTracking rejects other values", () => {
  assert.throws(
    () => parseConfig({ workflow: { stateTracking: "remote" } }),
    /Invalid value for workflow.stateTracking/,
  );
});

// Ambiguous outcomes must be rejected regardless of the state backend.
for (const mode of ["local", "labels"] as const) {
  for (const needsInfo of ["shared", "SHARED"]) {
    test(`${mode} rejects duplicate workflow labels (${needsInfo})`, () => {
      assert.throws(
        () =>
          parseConfig({
            workflow: { stateTracking: mode },
            labels: {
              needsInfo,
              ready: "shared",
              done: "other",
              inProgress: "other",
            },
          }),
        new ConfigError(
          'Workflow labels must be distinct: labels.ready and labels.needsInfo are both "shared".',
        ),
      );
    });
  }
}

test("a retired spec explainer label is accepted and never retained", () => {
  const { labels } = parseConfig({ labels: { specExplainer: "agent-ready" } });
  assert.equal("specExplainer" in labels, false);
});

test("the approval labels have defaults, keep a custom name, and refuse a non-string", () => {
  const { labels } = parseConfig({ labels: { skipPlanApproval: "go-ahead" } });
  assert.equal(labels.requireSpecApproval, "require-spec-approval");
  assert.equal(labels.skipSpecApproval, "skip-spec-approval");
  assert.equal(labels.requirePlanApproval, "require-plan-approval");
  assert.equal(labels.skipPlanApproval, "go-ahead");
  assert.equal(parseConfig({}).labels.skipPlanApproval, "skip-plan-approval");
  assert.throws(
    () => parseConfig({ labels: { skipPlanApproval: 3 } }),
    new ConfigError("Invalid type for labels.skipPlanApproval"),
  );
});

test("labels.includeSystemDesignPage has a default, keeps a custom name, and refuses a non-string", () => {
  assert.equal(
    parseConfig({}).labels.includeSystemDesignPage,
    "include-system-design-page",
  );
  assert.equal(
    parseConfig({ labels: { includeSystemDesignPage: "page-please" } }).labels
      .includeSystemDesignPage,
    "page-please",
  );
  assert.throws(
    () => parseConfig({ labels: { includeSystemDesignPage: 3 } }),
    new ConfigError("Invalid type for labels.includeSystemDesignPage"),
  );
});

// A shared name would ask for a page on every issue of a status.
test("labels.includeSystemDesignPage must differ from the status labels", () => {
  assert.throws(
    () => parseConfig({ labels: { includeSystemDesignPage: "Agent-Ready" } }),
    /Workflow labels must be distinct: labels\.ready and labels\.includeSystemDesignPage/,
  );
});

// One name for both would make the skip label require the approval.
test("the require and skip labels of a stage must differ", () => {
  assert.throws(
    () =>
      parseConfig({
        labels: {
          requireSpecApproval: "spec-approval",
          skipSpecApproval: "Spec-Approval",
        },
      }),
    /Workflow labels must be distinct: labels\.requireSpecApproval and labels\.skipSpecApproval/,
  );
});

test("cleanupHook accepts a script path or omission without allowing unknown keys", () => {
  assert.equal(
    parseConfig({ cleanupHook: "./scripts/cleanup.sh" }).cleanupHook,
    "./scripts/cleanup.sh",
  );
  assert.equal(parseConfig({}).cleanupHook, undefined);
  assert.equal(parseConfig({ cleanupHook: "" }).cleanupHook, "");
  for (const cleanupHook of [null, false, 42, [], {}]) {
    assert.throws(
      () => parseConfig({ cleanupHook }),
      new ConfigError("Invalid type for cleanupHook"),
    );
  }
  assert.throws(
    () => parseConfig({ cleanupHooks: "script.sh" }),
    new ConfigError("Unknown config key: cleanupHooks"),
  );
});

test("setupHook accepts a script path or omission and rejects other values", () => {
  assert.equal(
    parseConfig({ setupHook: "scripts/setup-worktree.sh" }).setupHook,
    "scripts/setup-worktree.sh",
  );
  assert.equal(parseConfig({}).setupHook, undefined);
  for (const setupHook of [null, false, 3, [], {}]) {
    assert.throws(
      () => parseConfig({ setupHook }),
      new ConfigError("Invalid type for setupHook"),
    );
  }
  for (const setupHook of ["", "  "]) {
    assert.throws(
      () => parseConfig({ setupHook }),
      new ConfigError(
        "Invalid value for setupHook: use a script path, or omit it",
      ),
    );
  }
});

test("selectionHook accepts a script path or omission and rejects other values", () => {
  assert.equal(
    parseConfig({ selectionHook: "scripts/rank.mjs" }).selectionHook,
    "scripts/rank.mjs",
  );
  assert.equal(parseConfig({}).selectionHook, undefined);
  for (const selectionHook of [null, false, 3, [], {}]) {
    assert.throws(
      () => parseConfig({ selectionHook }),
      new ConfigError("Invalid type for selectionHook"),
    );
  }
  for (const selectionHook of ["", "  "]) {
    assert.throws(
      () => parseConfig({ selectionHook }),
      new ConfigError(
        "Invalid value for selectionHook: use a script path, or omit it",
      ),
    );
  }
});

test("loadConfig validates the optional cleanupHook", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "patchmill-hook-config-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    join(root, CONFIG_FILE),
    JSON.stringify({ cleanupHook: "./scripts/cleanup.sh" }),
  );
  assert.equal((await loadConfig(root)).cleanupHook, "./scripts/cleanup.sh");
  await writeFile(
    join(root, CONFIG_FILE),
    JSON.stringify({ cleanupHook: null }),
  );
  await assert.rejects(
    loadConfig(root),
    new ConfigError("Invalid type for cleanupHook"),
  );
});

test("parseConfig fills an empty config with defaults", () => {
  assert.deepEqual(parseConfig({}), DEFAULT_CONFIG);
});

test("parseConfig overrides a nested value and retains other defaults", () => {
  assert.deepEqual(parseConfig({ pi: { timeoutMinutes: 5 } }), {
    ...DEFAULT_CONFIG,
    pi: { ...DEFAULT_CONFIG.pi, timeoutMinutes: 5 },
  });
});

for (const [path, raw] of [
  ["planning", { planning: {} }],
  ["pi.timeoutMinutes", { pi: { timeoutMinutes: "5" } }],
  ["host.provider", { host: { provider: "gitlab" } }],
  ["host.trustedAuthors", { host: { trustedAuthors: ["alice", 3] } }],
  ["git.baseBranch", { git: { baseBranch: 12 } }],
  [
    "workflow.specApproval.required",
    { workflow: { specApproval: { required: "yes" } } },
  ],
  ["labels.ready", { labels: { ready: false } }],
  ["labels.specExplainer", { labels: { specExplainer: 3 } }],
  ["pi", { pi: null }],
  ["workflow.specApproval", { workflow: { specApproval: [] } }],
  ["toString", { toString: "unknown" }],
  ["host.login", { "host.login": "alice" }],
  [
    "workflow.specApproval.required",
    { workflow: { "specApproval.required": false } },
  ],
] as const) {
  test(`parseConfig rejects invalid ${path}`, () => {
    assert.throws(
      () => parseConfig(raw),
      (error) => error instanceof ConfigError && error.message.includes(path),
    );
  });
}

test("parseConfig reports only the first invalid key", () => {
  assert.throws(
    () => parseConfig({ planning: {}, other: {} }),
    (error) => {
      assert.ok(error instanceof ConfigError);
      assert.match(error.message, /planning/);
      assert.doesNotMatch(error.message, /other/);
      return true;
    },
  );
});

for (const raw of [null, [], "config", 4, true, undefined]) {
  test(`parseConfig rejects non-object input ${JSON.stringify(raw)}`, () => {
    assert.throws(() => parseConfig(raw), ConfigError);
  });
}

test("parseConfig accepts nullable baseBranch and both host providers", () => {
  assert.equal(parseConfig({ git: { baseBranch: null } }).git.baseBranch, null);
  assert.equal(
    parseConfig({ git: { baseBranch: "main" } }).git.baseBranch,
    "main",
  );
  assert.equal(
    parseConfig({ host: { provider: "forgejo-tea" } }).host.provider,
    "forgejo-tea",
  );
});

test("parseConfig results do not share mutable defaults", () => {
  const config = parseConfig({});
  config.host.trustedAuthors.push("alice");
  config.labels.ready = "custom";
  assert.deepEqual(parseConfig({}).host.trustedAuthors, []);
  assert.equal(DEFAULT_CONFIG.labels.ready, "agent-ready");
});

test("trustedAuthors omits an empty login", () => {
  assert.deepEqual(
    trustedAuthors(
      parseConfig({ host: { login: "", trustedAuthors: ["alice"] } }),
    ),
    ["alice"],
  );
});

test("trustedAuthors deduplicates with login first and preserves order", () => {
  assert.deepEqual(
    trustedAuthors(
      parseConfig({
        host: {
          login: "alice",
          trustedAuthors: ["bob", "alice", "bob", "carol"],
        },
      }),
    ),
    ["alice", "bob", "carol"],
  );
});

test("loadConfig missing file directs the user to patchmill init", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "patchmill-config-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await assert.rejects(
    loadConfig(root),
    (error) =>
      error instanceof ConfigError && error.message.includes("patchmill init"),
  );
});

test("loadConfig reads and validates the repository config file", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "patchmill-config-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    join(root, CONFIG_FILE),
    JSON.stringify({ pi: { timeoutMinutes: 5 } }),
  );
  assert.equal((await loadConfig(root)).pi.timeoutMinutes, 5);
  await writeFile(join(root, CONFIG_FILE), JSON.stringify({ planning: {} }));
  await assert.rejects(
    loadConfig(root),
    (error) =>
      error instanceof ConfigError && error.message.includes("planning"),
  );
});

for (const text of ["{", "null", "[]", '"config"']) {
  test(`loadConfig rejects malformed or non-object JSON ${text}`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "patchmill-config-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    await writeFile(join(root, CONFIG_FILE), text);
    await assert.rejects(
      loadConfig(root),
      (error) =>
        error instanceof ConfigError && error.message.includes(CONFIG_FILE),
    );
  });
}

test("Tea selector never grants author trust when authenticated identity is unavailable", () => {
  assert.deepEqual(
    trustedAuthors(
      parseConfig({
        host: {
          provider: "forgejo-tea",
          login: "work",
          trustedAuthors: ["reviewer"],
        },
      }),
    ),
    ["reviewer"],
  );
});

test("run defaults apply when the section is absent", () => {
  assert.deepEqual(parseConfig({}).run, {
    triageIntervalMinutes: 5,
    conflictRetryMinutes: 30,
    idleBackoff: { initialSeconds: 60, maxSeconds: 900 },
    errorBackoff: { initialSeconds: 30, maxSeconds: 1800 },
    waitBackoff: { initialSeconds: 60, maxSeconds: 900 },
  });
});

test("run accepts partial overrides", () => {
  assert.deepEqual(
    parseConfig({ run: { idleBackoff: { maxSeconds: 120 } } }).run.idleBackoff,
    { initialSeconds: 60, maxSeconds: 120 },
  );
});

for (const path of [
  ["triageIntervalMinutes"],
  ["conflictRetryMinutes"],
  ["idleBackoff", "initialSeconds"],
  ["errorBackoff", "maxSeconds"],
  ["waitBackoff", "initialSeconds"],
  ["waitBackoff", "maxSeconds"],
]) {
  for (const value of [0, -1, Number.NaN]) {
    test(`run rejects ${String(value)} in run.${path.join(".")}`, () => {
      const run: Record<string, unknown> =
        path.length === 1
          ? { [path[0]!]: value }
          : { [path[0]!]: { [path[1]!]: value } };
      assert.throws(
        () => parseConfig({ run }),
        (error: unknown) =>
          error instanceof ConfigError &&
          error.message.includes(`run.${path.join(".")}`),
      );
    });
  }
}

test("run rejects a cap below its initial delay", () => {
  assert.throws(
    () =>
      parseConfig({
        run: { errorBackoff: { initialSeconds: 60, maxSeconds: 30 } },
      }),
    (error: unknown) =>
      error instanceof ConfigError &&
      /run\.errorBackoff\.maxSeconds/.test(error.message),
  );
});

test("run rejects unknown keys", () => {
  assert.throws(
    () => parseConfig({ run: { lane: 1 } }),
    /Unknown config key: run\.lane/,
  );
});

test("run rejects a wait longer than the timer limit", () => {
  // Node runs a longer timer after 1 ms, which would make backoff a tight loop.
  assert.throws(
    () => parseConfig({ run: { idleBackoff: { maxSeconds: 2_147_484 } } }),
    (error: unknown) =>
      error instanceof ConfigError &&
      /run\.idleBackoff\.maxSeconds/.test(error.message),
  );
  assert.equal(
    parseConfig({ run: { idleBackoff: { maxSeconds: 2_147_483 } } }).run
      .idleBackoff.maxSeconds,
    2_147_483,
  );
});

test("command timeout keys default to 20 and 25 minutes", () => {
  const { pi } = parseConfig({});
  assert.equal(pi.commandTimeoutMinutes, 20);
  assert.equal(pi.maxCommandTimeoutMinutes, 25);
});

test("command timeout keys accept 0 and fractions", () => {
  const { pi } = parseConfig({
    pi: { commandTimeoutMinutes: 0, maxCommandTimeoutMinutes: 0.5 },
  });
  assert.equal(pi.commandTimeoutMinutes, 0);
  assert.equal(pi.maxCommandTimeoutMinutes, 0.5);
});

test("a default longer than an enabled cap is rejected", () => {
  assert.throws(
    () =>
      parseConfig({
        pi: { commandTimeoutMinutes: 30, maxCommandTimeoutMinutes: 25 },
      }),
    (error: unknown) =>
      error instanceof ConfigError &&
      error.message.includes("pi.commandTimeoutMinutes") &&
      error.message.includes("pi.maxCommandTimeoutMinutes"),
  );
});

test("a default longer than a disabled cap is accepted", () => {
  const { pi } = parseConfig({
    pi: { commandTimeoutMinutes: 30, maxCommandTimeoutMinutes: 0 },
  });
  assert.equal(pi.commandTimeoutMinutes, 30);
});

test("invalid command timeout values are rejected", () => {
  for (const key of ["commandTimeoutMinutes", "maxCommandTimeoutMinutes"])
    for (const value of [-1, 35792, "20", Number.NaN])
      assert.throws(
        () =>
          parseConfig({
            pi: {
              commandTimeoutMinutes: 0,
              maxCommandTimeoutMinutes: 0,
              [key]: value,
            },
          }),
        ConfigError,
        `${key}=${String(value)}`,
      );
});

test("stall keys default to 10 and 3", () => {
  const { pi } = parseConfig({});
  assert.equal(pi.stallStopMinutes, 10);
  assert.equal(pi.maxStalls, 3);
});

test("stall keys accept 0", () => {
  const { pi } = parseConfig({ pi: { stallStopMinutes: 0, maxStalls: 0 } });
  assert.equal(pi.stallStopMinutes, 0);
  assert.equal(pi.maxStalls, 0);
});

test("pi.stallStopMinutes accepts 0.01", () => {
  assert.equal(
    parseConfig({ pi: { stallStopMinutes: 0.01 } }).pi.stallStopMinutes,
    0.01,
  );
});

test("pi.stallStopMinutes rejects -1 and 35792", () => {
  for (const value of [-1, 35792, Number.NaN])
    assert.throws(
      () => parseConfig({ pi: { stallStopMinutes: value } }),
      (error: unknown) =>
        error instanceof ConfigError &&
        error.message.includes("pi.stallStopMinutes"),
      String(value),
    );
});

test("pi.maxStalls rejects 1.5, -1 and 101", () => {
  for (const value of [1.5, -1, 101])
    assert.throws(
      () => parseConfig({ pi: { maxStalls: value } }),
      (error: unknown) =>
        error instanceof ConfigError && error.message.includes("pi.maxStalls"),
      String(value),
    );
});

test("a stall stop shorter than the command cap is accepted", () => {
  const { pi } = parseConfig({
    pi: { stallStopMinutes: 5, maxCommandTimeoutMinutes: 25 },
  });
  assert.equal(pi.stallStopMinutes, 5);
});

test("a string stall key gives a type error", () => {
  assert.throws(
    () => parseConfig({ pi: { maxStalls: "3" } }),
    /Invalid type for pi\.maxStalls/,
  );
});

test("pi.timeoutMinutes defaults to null: no Session cap", () => {
  assert.equal(DEFAULT_CONFIG.pi.timeoutMinutes, null);
  assert.equal(parseConfig({}).pi.timeoutMinutes, null);
});

for (const value of [null, 0.5, 35791]) {
  test(`pi.timeoutMinutes accepts ${value}`, () => {
    assert.equal(
      parseConfig({ pi: { timeoutMinutes: value } }).pi.timeoutMinutes,
      value,
    );
  });
}

for (const value of [0, -1, 35792, Infinity]) {
  test(`pi.timeoutMinutes rejects ${value}`, () => {
    assert.throws(
      () => parseConfig({ pi: { timeoutMinutes: value } }),
      (error: unknown) =>
        error instanceof ConfigError &&
        error.message ===
          "Invalid value for pi.timeoutMinutes: use null for no cap, or a number greater than 0 and at most 35791",
    );
  });
}

test("pi.timeoutMinutes rejects a string with an error that names it", () => {
  assert.throws(
    () => parseConfig({ pi: { timeoutMinutes: "90" } }),
    (error: unknown) =>
      error instanceof ConfigError &&
      error.message.includes("pi.timeoutMinutes"),
  );
});
test("skills.selection defaults to null", () => {
  assert.equal(parseConfig({}).skills.selection, null);
  assert.equal(DEFAULT_CONFIG.skills.selection, null);
});
test("skills.selection accepts a path and null", () => {
  assert.equal(
    parseConfig({ skills: { selection: "x" } }).skills.selection,
    "x",
  );
  assert.equal(
    parseConfig({ skills: { selection: null } }).skills.selection,
    null,
  );
});
test("skills.selection rejects a number", () => {
  assert.throws(
    () => parseConfig({ skills: { selection: 3 } }),
    (error: unknown) =>
      error instanceof ConfigError &&
      /Invalid type for skills.selection/.test(error.message),
  );
});

test("accepts control-plane state tracking", () => {
  const config = parseConfig({ workflow: { stateTracking: "control-plane" } });
  assert.equal(config.workflow.stateTracking, "control-plane");
  assert.equal(config.controlPlane.url, null);
  assert.deepEqual(DEFAULT_CONFIG.controlPlane, { url: null });
});

test("accepts controlPlane.url in control-plane mode", () => {
  const config = parseConfig({
    workflow: { stateTracking: "control-plane" },
    controlPlane: { url: "https://cp.example.org:4281/" },
  });
  assert.equal(config.controlPlane.url, "https://cp.example.org:4281/");
});

test("rejects controlPlane.url in labels and local modes", () => {
  for (const stateTracking of ["labels", "local"] as const)
    assert.throws(
      () =>
        parseConfig({
          workflow: { stateTracking },
          controlPlane: { url: "http://127.0.0.1:4281" },
        }),
      (error: unknown) =>
        error instanceof ConfigError &&
        error.message.includes("controlPlane.url"),
    );
});

test("rejects a controlPlane.url with credentials, query, fragment, or a non-http scheme", () => {
  for (const url of [
    "http://user:pass@127.0.0.1:4281",
    "http://127.0.0.1:4281/?a=1",
    "http://127.0.0.1:4281/#x",
    "ftp://127.0.0.1:4281",
    "not a url",
  ])
    assert.throws(
      () =>
        parseConfig({
          workflow: { stateTracking: "control-plane" },
          controlPlane: { url },
        }),
      /controlPlane\.url/,
      url,
    );
});

test("pull request draft keys default to false", () => {
  assert.deepEqual(parseConfig({}).draftPullRequests, {
    planning: false,
    implementation: false,
  });
});

test("pull request draft keys load booleans", () => {
  const config = parseConfig({
    draftPullRequests: { implementation: true },
  });
  assert.equal(config.draftPullRequests.implementation, true);
  assert.equal(config.draftPullRequests.planning, false);
});

test("pull request draft keys reject a string", () => {
  assert.throws(
    () => parseConfig({ draftPullRequests: { planning: "yes" } }),
    (error) =>
      error instanceof ConfigError &&
      error.message.includes("draftPullRequests.planning"),
  );
});

test("review.maxRounds defaults to 5 and accepts 1 and 20", () => {
  assert.equal(parseConfig({}).review.maxRounds, 5);
  for (const value of [1, 20])
    assert.equal(
      parseConfig({ review: { maxRounds: value } }).review.maxRounds,
      value,
    );
});

test("review.maxRounds rejects 0, 21 and 1.5", () => {
  for (const value of [0, 21, 1.5])
    assert.throws(
      () => parseConfig({ review: { maxRounds: value } }),
      (error: unknown) =>
        error instanceof ConfigError &&
        error.message.includes("review.maxRounds"),
      String(value),
    );
});
