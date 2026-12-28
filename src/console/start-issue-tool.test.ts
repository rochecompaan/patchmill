import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createPatchmillExtension } from "./extension.ts";
import { SubagentsClient } from "./subagents-client.ts";
import { fakeExtensionApi } from "../../test-support/fake-extension-api.ts";

const accepted = (issue: number) =>
  `Issue run #${issue} starts when this turn ends. The console then switches to the session of issue #${issue}. If the maintainer interrupts this turn, the run does not start.`;
const command = (issue: number) => ({
  text: `/patchmill-issue ${issue}`,
  options: { expandPromptTemplates: true },
});

type Api = ReturnType<typeof fakeExtensionApi>;
const start = (api: Api, issue: number) =>
  api.callTool("patchmill_start_issue_run", { issue });
const settle = (api: Api, aborted = false) =>
  api.fire("agent_settled", { aborted });

/** A started console that has no issue. */
async function consoleWithoutIssue(t: TestContext) {
  const api = fakeExtensionApi();
  await createPatchmillExtension({
    switchIssue: async () => {},
    startRun: async () => ({ status: "no-work" }),
  })(api);
  t.after(() => api.fire("session_shutdown"));
  await api.fire("session_start");
  return api;
}

test("the tool starts an issue once, after the turn, in a console without an issue", async (t) => {
  const api = await consoleWithoutIssue(t);
  assert.equal(await start(api, 10), accepted(10));
  assert.deepEqual(api.userMessages, []);
  await settle(api);
  await settle(api);
  assert.deepEqual(api.userMessages, [command(10)]);
});

test("the tool rejects a number that is not a positive integer", async (t) => {
  const api = await consoleWithoutIssue(t);
  for (const issue of [0, -1, 1.5, 2 ** 53])
    assert.equal(
      await start(api, issue),
      "The issue number must be a positive integer.",
    );
  await settle(api);
  assert.deepEqual(api.userMessages, []);
});

test("an aborted turn cancels the start", async (t) => {
  const api = await consoleWithoutIssue(t);
  assert.equal(await start(api, 10), accepted(10));
  await settle(api, true);
  await settle(api);
  assert.deepEqual(api.userMessages, []);
});

test("the last accepted issue starts", async (t) => {
  const api = await consoleWithoutIssue(t);
  for (const issue of [10, 11, 0]) await start(api, issue);
  await settle(api);
  assert.deepEqual(api.userMessages, [command(11)]);
});

test("the tool reports an active Issue run", async (t) => {
  const api = fakeExtensionApi();
  let release!: () => void;
  const running = new Promise<void>((resolve) => {
    release = resolve;
  });
  await createPatchmillExtension({
    firstIssue: 9,
    switchIssue: async () => {},
    startRun: async () => {
      await running;
      return { status: "no-work" };
    },
  })(api);
  // Shutdown waits for the active run.
  t.after(async () => {
    release();
    await api.fire("session_shutdown");
  });
  await api.fire("session_start");
  assert.equal(await start(api, 10), "An Issue run is already active.");
  await settle(api);
  assert.deepEqual(api.userMessages, []);
});

test("the tool reports pending and failed stray-worker cleanup", async (t) => {
  const api = fakeExtensionApi();
  let fail!: (error: Error) => void;
  const pending = new Promise<{ id: string; state: string }[]>((_, reject) => {
    fail = reject;
  });
  class PendingClient extends SubagentsClient {
    override activeWorkers() {
      return pending;
    }
  }
  await createPatchmillExtension({
    client: (events) => new PendingClient(events),
    switchIssue: async () => {},
    startRun: async () => ({ status: "no-work" }),
  })(api);
  t.after(() => api.fire("session_shutdown"));
  const startup = api.fire("session_start");
  try {
    assert.equal(
      await start(api, 10),
      "Stray-worker cleanup is pending. Patchmill will not start the Issue run.",
    );
  } finally {
    fail(new Error("status unavailable"));
    await startup;
  }
  assert.equal(
    await start(api, 10),
    "Stray-worker cleanup failed: status unavailable. Patchmill will not start the Issue run.",
  );
  await settle(api);
  assert.deepEqual(api.userMessages, []);
});
