import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { CONFIG_FILE } from "../../../config/config.ts";
import { createSampleRunDataSource } from "../../../web/sample-data.ts";
import { main, type ServeMainOptions } from "./main.ts";

async function repo(t: TestContext, stateTracking?: string) {
  const root = await mkdtemp(join(tmpdir(), "patchmill-serve-mode-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  if (stateTracking)
    await writeFile(
      join(root, CONFIG_FILE),
      JSON.stringify({ workflow: { stateTracking } }),
    );
  return root;
}

function harness(repoRoot: string) {
  const out: string[] = [];
  const err: string[] = [];
  const events: string[] = [];
  let serverOptions: Parameters<
    NonNullable<ServeMainOptions["startServer"]>
  >[0];
  const presence = {
    join: () => () => {},
    typing: () => false,
    setAttending: () => false,
    isAttending: () => false,
    hasPendingAttendance: () => false,
  };
  const options: ServeMainOptions = {
    repoRoot,
    env: {},
    output: { stdout: (s) => out.push(s), stderr: (s) => err.push(s) },
    createSource: async () => {
      events.push("createSource");
      return {
        source: createSampleRunDataSource(),
        sessions: {} as never,
        presence,
      };
    },
    startControlPlane: async () => {
      events.push("startControlPlane");
      return {
        apiUrl: "http://127.0.0.1:4281",
        apiExposed: false,
        source: createSampleRunDataSource(),
        presence,
        close: async () => {
          events.push("control-plane closed");
        },
      };
    },
    startServer: async (input) => {
      serverOptions = input;
      events.push("startServer");
      return {
        origin: "http://127.0.0.1:4280",
        url: "http://127.0.0.1:4280/?token=test",
        networkExposed: false,
        closed: Promise.resolve(),
        close: async () => {
          events.push("web closed");
        },
      };
    },
  };
  return {
    out,
    err,
    events,
    options,
    server: () => serverOptions,
  };
}

const FLAG_REFUSAL =
  'Use --api-host, --api-port, --db, --poll-interval, and --max-assignments-per-runner only with workflow.stateTracking "control-plane".';

for (const stateTracking of ["labels", "local"])
  test(`${stateTracking} mode keeps the Session hub and never starts the control plane`, async (t) => {
    const h = harness(await repo(t, stateTracking));
    assert.equal(await main([], h.options), 0);
    assert.deepEqual(h.events, ["createSource", "startServer", "web closed"]);
    assert.ok(h.server()?.sessions);
    for (const flags of [
      ["--api-host", "127.0.0.1"],
      ["--api-port", "5000"],
      ["--db", "/tmp/x.db"],
      ["--poll-interval", "1m"],
      ["--max-assignments-per-runner", "5"],
    ]) {
      const refused = harness(await repo(t, stateTracking));
      assert.equal(await main(flags, refused.options), 1);
      assert.deepEqual(refused.err, [FLAG_REFUSAL]);
      assert.deepEqual(refused.events, []);
    }
  });

test("--sample without a config file still starts", async (t) => {
  const h = harness(await repo(t));
  assert.equal(await main(["--sample"], h.options), 0);
  assert.match(h.out[0]!, /^Patchmill sample data:/);
  assert.equal(h.events.includes("startControlPlane"), false);
});

test("--sample with a control-plane config is refused", async (t) => {
  const h = harness(await repo(t, "control-plane"));
  assert.equal(await main(["--sample"], h.options), 1);
  assert.deepEqual(h.err, ["--sample does not work in control-plane mode."]);
  assert.deepEqual(h.events, []);
});

test("control-plane mode serves its board without a Session hub", async (t) => {
  const h = harness(await repo(t, "control-plane"));
  assert.equal(await main([], h.options), 0);
  assert.deepEqual(h.events, [
    "startControlPlane",
    "startServer",
    "web closed",
    "control-plane closed",
  ]);
  assert.equal(h.server()?.sessions, undefined);
  assert.ok(h.server()?.presence);
  assert.equal(h.out.length, 2);
  assert.equal(h.out[0], "Patchmill control-plane API: http://127.0.0.1:4281");
  const prefix = "Patchmill board: http://127.0.0.1:4280/?token=";
  assert.ok(h.out[1]!.startsWith(prefix), h.out[1]);
  const link = new URL(h.out[1]!.slice("Patchmill board: ".length));
  assert.equal(
    h.server()!.auth.exchange("GET", link.pathname + link.search).kind,
    "redirect",
  );
});

test("control-plane mode refuses a bad public origin before it starts", async (t) => {
  const h = harness(await repo(t, "control-plane"));
  h.options.env = { PATCHMILL_SERVE_PUBLIC_ORIGIN: "https://env.example/x" };
  assert.equal(await main([], h.options), 1);
  assert.deepEqual(h.events, []);
  assert.match(h.err[0]!, /^PATCHMILL_SERVE_PUBLIC_ORIGIN must be/);
});

test("an http public origin gives a cookie without Secure", async (t) => {
  const h = harness(await repo(t, "control-plane"));
  assert.equal(
    await main(["--public-origin", "http://board.example"], h.options),
    0,
  );
  assert.equal(
    h.out[1],
    `Patchmill board: http://board.example/?token=${encodeURIComponent(h.server()!.auth.token)}`,
  );
  const auth = h.server()!.auth;
  const result = auth.exchange(
    "GET",
    "/?token=" + encodeURIComponent(auth.token),
  );
  if (result.kind !== "redirect") assert.fail();
  assert.doesNotMatch(result.cookie, /Secure/);
});

test("control-plane mode closes the control plane when the web server cannot start", async (t) => {
  const h = harness(await repo(t, "control-plane"));
  h.options.startServer = async () => {
    throw new Error("address in use");
  };
  assert.equal(await main([], h.options), 1);
  assert.deepEqual(h.events, ["startControlPlane", "control-plane closed"]);
  assert.match(h.err.join("\n"), /address in use/);
});
