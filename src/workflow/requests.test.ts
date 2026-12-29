import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import {
  scriptedParticipant,
  setupWorkflow,
} from "../../test-support/workflow-fixture.ts";
import {
  claimRequest,
  requestsFolder,
  sendRequest,
  serveRequests,
  type StepRequest,
} from "./requests.ts";
import { archiveRunState, writeRunState } from "./state.ts";

async function folder(t: TestContext): Promise<string> {
  const dir = await fs.mkdtemp(join(tmpdir(), "patchmill-requests-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return join(dir, "requests");
}

const setRequest = (over: Partial<StepRequest> = {}) =>
  ({
    runId: "run-1",
    kind: "set",
    visit: 1,
    step: "two",
    request: randomUUID(),
    ...over,
  }) as StepRequest & { request: string };

test("a request gets one answer and leaves no files", async (t) => {
  const dir = await folder(t);
  const seen: StepRequest[] = [];
  const stop = await serveRequests(dir, async (request) => {
    seen.push(request);
    return { ok: true, now: "Moved." };
  });
  const request = setRequest();
  assert.deepEqual(await sendRequest(dir, request), {
    ok: true,
    now: "Moved.",
  });
  await stop();
  assert.deepEqual(seen, [request]);
  assert.deepEqual(await fs.readdir(dir), []);
});

test("a damaged request gets a refusal and does not stop the server", async (t) => {
  const dir = await folder(t);
  await fs.mkdir(dir, { recursive: true });
  const damaged = randomUUID();
  await fs.writeFile(join(dir, `${damaged}.json`), "{");
  await fs.writeFile(join(dir, `${randomUUID()}.json`), '{"kind":"end"}');
  const stop = await serveRequests(dir, async () => ({ ok: true, now: "ok" }));
  const answer = await claimRequest(dir, damaged);
  assert.equal(answer?.ok, false);
  assert.deepEqual(await sendRequest(dir, setRequest()), {
    ok: true,
    now: "ok",
  });
  await stop();
});

test("an untaken request is withdrawn and never applied", async (t) => {
  const dir = await folder(t);
  const answer = await sendRequest(dir, setRequest(), { takeMs: 0 });
  assert.ok(!answer.ok);
  assert.match(answer.reason, /does not serve step commands/);
  const stop = await serveRequests(dir, () =>
    assert.fail("the request was applied"),
  );
  await stop();
});

test("a taken request waits for its answer after the limit", async (t) => {
  const dir = await folder(t);
  await fs.mkdir(dir, { recursive: true });
  const sent = sendRequest(dir, setRequest(), { takeMs: 500 });
  while (!(await fs.readdir(dir)).some((name) => /^[^.]+\.json$/.test(name)))
    await new Promise((resolve) => setTimeout(resolve, 5));
  // A new server takes the request in its first scan, before the limit.
  const serving = serveRequests(
    dir,
    () =>
      new Promise((resolve) =>
        setTimeout(() => resolve({ ok: true, now: "late" }), 1500),
      ),
  );
  assert.deepEqual(await sent, { ok: true, now: "late" });
  await (
    await serving
  )();
});

test("an answer that cannot be written is written later", async (t) => {
  const dir = await folder(t);
  const request = setRequest();
  // A folder in the place of the file makes the write fail.
  const blocker = join(dir, `${request.request}.answer.json.tmp`);
  await fs.mkdir(blocker, { recursive: true });
  let applied = 0;
  const warnings: string[] = [];
  const stop = await serveRequests(
    dir,
    async () => {
      applied += 1;
      return { ok: true, now: "Moved." };
    },
    (line) => warnings.push(line),
  );
  const sent = sendRequest(dir, request);
  while (applied === 0) await new Promise((resolve) => setTimeout(resolve, 20));
  await new Promise((resolve) => setTimeout(resolve, 1500));
  await fs.rm(blocker, { recursive: true });
  assert.deepEqual(await sent, { ok: true, now: "Moved." });
  await stop();
  assert.equal(applied, 1);
  assert.equal(warnings.length, 1);
});

const LOG_STEPS = `name: flow
description: A test.
steps:
  - { id: one, run: echo one >>$PATCHMILL_RUN_DIR/log }
  - { id: two, run: echo two >>$PATCHMILL_RUN_DIR/log }
  - { id: three, run: echo three >>$PATCHMILL_RUN_DIR/log }
`;

/** A request that a dead owner had taken. */
async function takenRequest(dir: string, request: StepRequest) {
  await fs.mkdir(requestsFolder(dir), { recursive: true });
  await fs.writeFile(
    join(requestsFolder(dir), `${request.request}.taken.json`),
    JSON.stringify(request),
  );
}

test("a taken set wins over the step that the dead owner ran", async (t) => {
  const f = await setupWorkflow(t, { yaml: LOG_STEPS });
  const engine = f.engine();
  await engine.start("flow");
  const { runId } = await f.state();
  const request = setRequest({ runId, step: "three" } as Partial<StepRequest>);
  await takenRequest(f.workflowDir, request);
  assert.deepEqual(await engine.advance(), { kind: "ended", status: "done" });
  const log = await fs.readFile(join(await f.runFolder(), "log"), "utf8");
  assert.equal(log, "three\n");
  const answer = await claimRequest(
    requestsFolder(f.workflowDir),
    request.request,
  );
  assert.equal(answer?.ok, true);
});

for (const place of ["current", "archived"] as const)
  test(`a second owner finds a change of the first in the ${place} run`, async (t) => {
    const f = await setupWorkflow(t, { yaml: LOG_STEPS });
    const engine = f.engine(scriptedParticipant({}).participant);
    await engine.start("flow");
    const { runId } = await f.state();
    const request = setRequest({ runId } as Partial<StepRequest>);
    assert.ok((await engine.settle(request)).ok);
    if (place === "archived") {
      const state = await f.state();
      await writeRunState(f.workflowDir, {
        ...state,
        status: { kind: "ended", status: "done" },
      });
      await archiveRunState(f.workflowDir);
      await engine.start("flow");
    }
    await takenRequest(f.workflowDir, request);
    await engine.advance();
    assert.deepEqual(
      await claimRequest(requestsFolder(f.workflowDir), request.request),
      { ok: true, now: 'The run is now at step "two".' },
    );
    const { history } = await f.state();
    assert.equal(
      history.filter((entry) => entry.request === request.request).length,
      place === "current" ? 1 : 0,
    );
  });

test("a request for a replaced run without its change is refused", async (t) => {
  const f = await setupWorkflow(t, { yaml: LOG_STEPS });
  const engine = f.engine();
  await engine.start("flow");
  const { runId } = await f.state();
  await engine.advance();
  await engine.start("flow");
  const answer = await engine.settle(
    setRequest({ runId } as Partial<StepRequest>),
  );
  assert.ok(!answer.ok);
  assert.match(answer.reason, /is over/);
});
