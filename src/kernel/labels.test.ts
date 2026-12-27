import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_CONFIG, type LabelsConfig } from "../config/config.ts";
import type { Host, LabelDefinition } from "../host/types.ts";
import { ensureLabels, labelCatalog, missingLabels } from "./labels.ts";

const labels: LabelsConfig = {
  ready: "queue",
  inProgress: "working",
  needsInfo: "question",
  done: "finished",
  unsuitable: "manual",
  specExplainer: "explain",
  requireSpecApproval: "ask-spec",
  skipSpecApproval: "trust-spec",
  requirePlanApproval: "ask-plan",
  skipPlanApproval: "trust-plan",
};
const names = [
  "queue",
  "working",
  "question",
  "finished",
  "manual",
  "explain",
  "ask-spec",
  "trust-spec",
  "ask-plan",
  "trust-plan",
];

function fakeHost(existing: LabelDefinition[]) {
  const stored = structuredClone(existing);
  let lists = 0;
  const unexpected = async (): Promise<never> => {
    throw new Error("Unexpected host operation");
  };
  const host: Host = {
    checkCli: unexpected,
    repository: unexpected,
    listOpenIssues: unexpected,
    listOpenPullRequests: unexpected,
    viewIssue: unexpected,
    parentIssue: async () => undefined,
    listIssueDependencies: unexpected,
    addIssueDependency: unexpected,
    setLabels: unexpected,
    commentIssue: unexpected,
    pushRepository: unexpected,
    listPullRequests: unexpected,
    listLabels: async () => {
      lists++;
      return stored.map((label) => label.name);
    },
    createLabel: async (label) => {
      stored.push(structuredClone(label));
    },
  };
  return { host, stored, lists: () => lists };
}

test("catalog maps all ten roles to configured names and keeps role metadata", () => {
  const custom = labelCatalog(labels);
  assert.deepEqual(
    custom.map((label) => label.name),
    names,
  );
  const defaults = labelCatalog(DEFAULT_CONFIG.labels);
  assert.equal(defaults.length, 10);
  assert.deepEqual(
    custom.map(({ color, description }) => ({ color, description })),
    defaults.map(({ color, description }) => ({ color, description })),
  );
  custom[0]!.name = "changed";
  assert.equal(labelCatalog(labels)[0]!.name, "queue");
});

test("ensureLabels lists once, creates only the missing names, and preserves existing metadata and unrelated labels", async () => {
  const existing = ["queue", "approved", "finished", "unrelated"].map(
    (name) => ({ name, color: "123456", description: "Keep me" }),
  );
  const h = fakeHost(existing);
  assert.deepEqual(await ensureLabels(h.host, labels), [
    "working",
    "question",
    "manual",
    "explain",
    "ask-spec",
    "trust-spec",
    "ask-plan",
    "trust-plan",
  ]);
  assert.equal(h.lists(), 1);
  assert.deepEqual(h.stored.slice(0, 4), existing);
  assert.deepEqual(
    h.stored.slice(4),
    labelCatalog(labels).filter(
      (label) => !existing.some((old) => old.name === label.name),
    ),
  );
  assert.deepEqual(await ensureLabels(h.host, labels), []);
  assert.equal(h.stored.length, 12);
});

test("ensureLabels propagates list and create errors without continuing", async () => {
  const failure = new Error("host unavailable");
  const h = fakeHost([]);
  h.host.listLabels = async () => {
    throw failure;
  };
  await assert.rejects(
    ensureLabels(h.host, labels),
    (error) => error === failure,
  );
  assert.deepEqual(h.stored, []);
  h.host.listLabels = async () => [];
  let attempts = 0;
  h.host.createLabel = async () => {
    attempts++;
    throw failure;
  };
  await assert.rejects(
    ensureLabels(h.host, labels),
    (error) => error === failure,
  );
  assert.equal(attempts, 1);
});

test("two roles sharing a missing label create and return that name once", async () => {
  const shared = { ...labels, ready: "shared", unsuitable: "shared" };
  const h = fakeHost(
    Object.values(shared)
      .filter((name) => name !== "shared")
      .map((name) => ({ name, color: "123456", description: "Existing" })),
  );
  assert.deepEqual(await ensureLabels(h.host, shared), ["shared"]);
  assert.equal(h.stored.filter((label) => label.name === "shared").length, 1);
});

test("ensureLabels creates the missing spec explainer label", async () => {
  const h = fakeHost(
    labelCatalog(DEFAULT_CONFIG.labels).filter(
      (label) => label.name !== "spec-explainer",
    ),
  );
  assert.deepEqual(await ensureLabels(h.host, DEFAULT_CONFIG.labels), [
    "spec-explainer",
  ]);
  assert.deepEqual(h.stored.at(-1), {
    name: "spec-explainer",
    color: "#1d76db",
    description: "Planning makes a spec explainer page for this issue",
  });
});

// The host refuses a second name that differs only in letter case.
test("an approval label in another letter case is present; a status label is not", async () => {
  const inventory = labelCatalog(DEFAULT_CONFIG.labels).map((label) => ({
    ...label,
    name:
      label.name === "skip-spec-approval"
        ? "Skip-Spec-Approval"
        : label.name === "agent-ready"
          ? "Agent-Ready"
          : label.name,
  }));
  assert.deepEqual(
    missingLabels(
      DEFAULT_CONFIG.labels,
      inventory.map((label) => label.name),
    ).map((label) => label.name),
    ["agent-ready"],
  );
  const h = fakeHost(inventory);
  assert.deepEqual(await ensureLabels(h.host, DEFAULT_CONFIG.labels), [
    "agent-ready",
  ]);
});
