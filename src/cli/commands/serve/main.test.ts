import assert from "node:assert/strict";
import { test } from "node:test";
import { main, type ServeMainOptions } from "./main.ts";
import { createSampleRunDataSource } from "../../../web/sample-data.ts";
for (const signal of ["SIGINT", "SIGTERM"] as const)
  test(`${signal} closes serve and restores signal handlers`, async () => {
    const before = process.listeners(signal);
    const lines: string[] = [];
    let closeCount = 0,
      resolve!: () => void;
    const closed = new Promise<void>((r) => (resolve = r));
    let closing: Promise<void> | undefined;
    const result = main(["--sample"], {
      output: {
        stdout: (l) => {
          lines.push(l);
          queueMicrotask(() => process.emit(signal));
        },
        stderr: assert.fail,
      },
      env: {},
      startServer: async () => ({
        origin: "http://127.0.0.1:4280",
        url: "http://127.0.0.1:4280/?token=test",
        networkExposed: false,
        closed,
        close: () =>
          (closing ??= Promise.resolve().then(() => {
            closeCount++;
            resolve();
          })),
      }),
    });
    assert.equal(await result, 0);
    assert.equal(closeCount, 1);
    assert.match(lines[0]!, /Patchmill sample data:/);
    assert.deepEqual(process.listeners(signal), before);
  });
test("a repeated signal while Web sessions stop keeps serve in charge", async () => {
  const before = process.listeners("SIGINT");
  const out: string[] = [];
  const err: string[] = [];
  const sessions = Promise.withResolvers<void>();
  let closes = 0;
  let closing: Promise<void> | undefined;
  const closed = Promise.withResolvers<void>();
  const result = main([], {
    output: {
      stdout: (l) => {
        out.push(l);
        queueMicrotask(() => process.emit("SIGINT"));
      },
      stderr: (l) => err.push(l),
    },
    env: {},
    createSource: async () => ({
      source: createSampleRunDataSource(),
      sessions: {} as never,
    }),
    startServer: async () => ({
      origin: "http://127.0.0.1:4280",
      url: "http://127.0.0.1:4280/?token=test",
      networkExposed: false,
      closed: closed.promise,
      close: () =>
        (closing ??= (async () => {
          closes++;
          // The HTTP server closes first; the Web sessions take longer.
          closed.resolve();
          await sessions.promise;
        })()),
    }),
  });
  await new Promise((r) => setImmediate(r));
  // While the sessions stop, a second Ctrl-C must not reach Node's default.
  assert.equal(process.listeners("SIGINT").length, before.length + 1);
  process.emit("SIGINT");
  await new Promise((r) => setImmediate(r));
  assert.equal(closes, 1);
  sessions.resolve();
  assert.equal(await result, 0);
  assert.deepEqual(process.listeners("SIGINT"), before);
  assert.match(err.join("\n"), /Stopping the Web sessions/);
  assert.match(err.join("\n"), /Still stopping/);
});
test("serve selects repository data by default and prints the real board prefix", async () => {
  const lines: string[] = [];
  let selected: boolean | undefined;
  const code = await main([], {
    env: {},
    output: { stdout: (s) => lines.push(s), stderr: assert.fail },
    createSource: async (input) => {
      selected = input.sample;
      return { source: createSampleRunDataSource() };
    },
    startServer: async () => ({
      origin: "http://127.0.0.1:4280",
      url: "http://127.0.0.1:4280/?token=test",
      networkExposed: false,
      closed: Promise.resolve(),
      close: async () => {},
    }),
  });
  assert.equal(code, 0);
  assert.equal(selected, false);
  assert.match(lines[0]!, /^Patchmill board:/);
});

test("help and invalid args are effect free and bind failure prints no link", async () => {
  const out: string[] = [],
    err: string[] = [];
  const output = {
    stdout: (s: string) => out.push(s),
    stderr: (s: string) => err.push(s),
  };
  assert.equal(
    await main(["--help"], {
      output,
      env: { PATCHMILL_SERVE_TOKEN: "" },
      startServer: async () => assert.fail("started"),
    }),
    0,
  );
  assert.equal(
    await main(["--port", "0"], {
      output,
      startServer: async () => assert.fail("started"),
    }),
    1,
  );
  out.length = 0;
  assert.equal(
    await main(["--sample"], {
      output,
      env: {},
      startServer: async () => {
        throw Error("address in use");
      },
    }),
    1,
  );
  assert.deepEqual(out, []);
  assert.match(err.join("\n"), /address in use/);
});

test("live data passes presence and waitFeed to the server", async () => {
  const presence = {
    join: () => () => {},
    typing: () => false,
    setAttending: () => false,
    isAttending: () => false,
    hasPendingAttendance: () => false,
  };
  const waitFeed = {
    snapshot: () => [],
    subscribe: () => () => {},
    close: () => {},
  };
  let receivedPresence: unknown;
  let receivedWaitFeed: unknown;
  const code = await main([], {
    env: {},
    output: { stdout: () => {}, stderr: assert.fail },
    createSource: async () => ({
      source: createSampleRunDataSource(),
      presence,
      waitFeed,
    }),
    startServer: async (options) => {
      receivedPresence = options.presence;
      receivedWaitFeed = options.waitFeed;
      return {
        origin: "http://127.0.0.1:4280",
        url: "http://127.0.0.1:4280/?token=test",
        networkExposed: false,
        closed: Promise.resolve(),
        close: async () => {},
      };
    },
  });
  assert.equal(code, 0);
  assert.equal(receivedPresence, presence);
  assert.equal(receivedWaitFeed, waitFeed);
});

type StartOptions = Parameters<NonNullable<ServeMainOptions["startServer"]>>[0];
async function startup(args: string[], env: NodeJS.ProcessEnv) {
  const out: string[] = [],
    err: string[] = [];
  let options: StartOptions | undefined;
  let sourceCalls = 0;
  const code = await main(args, {
    env,
    output: { stdout: (s) => out.push(s), stderr: (s) => err.push(s) },
    createSource: async () => {
      sourceCalls++;
      return { source: createSampleRunDataSource() };
    },
    startControlPlane: async () => assert.fail("control plane started"),
    startServer: async (received) => {
      options = received;
      return {
        origin: "http://127.0.0.1:4280",
        url: "http://127.0.0.1:4280/?token=" + received.auth.token,
        networkExposed: false,
        closed: Promise.resolve(),
        close: async () => {},
      };
    },
  });
  return { code, out, err, options, sourceCalls };
}
const cases = [
  {
    args: ["--public-origin", "https://board.example"],
    origin: "https://board.example",
  },
  { args: [], origin: "http://127.0.0.1:4280" },
];
test("a configured token never appears in the output", async () => {
  const token = "secret token+529";
  for (const { args, origin } of cases) {
    const { code, out, err } = await startup(args, {
      PATCHMILL_SERVE_TOKEN: token,
    });
    assert.equal(code, 0);
    for (const line of [...out, ...err])
      for (const part of ["secret", "529", encodeURIComponent(token)])
        assert.ok(!line.includes(part), line);
    assert.deepEqual(out, [
      `Patchmill board: ${origin}/`,
      `Use the token from PATCHMILL_SERVE_TOKEN to log in: ${origin}/?token=<token>`,
    ]);
  }
});
test("a generated token prints a working link", async () => {
  for (const { args, origin } of cases) {
    const { code, out, options } = await startup(args, {});
    assert.equal(code, 0);
    const prefix = `Patchmill board: ${origin}/?token=`;
    assert.ok(out[0]!.startsWith(prefix), out[0]);
    const url = new URL(out[0]!.slice("Patchmill board: ".length));
    assert.equal(
      options!.auth.exchange("GET", url.pathname + url.search).kind,
      "redirect",
    );
  }
});
test("the public origin flag wins over the environment", async () => {
  const { code, options } = await startup(
    ["--public-origin", "https://flag.example"],
    { PATCHMILL_SERVE_PUBLIC_ORIGIN: "https://env.example" },
  );
  assert.equal(code, 0);
  assert.equal(options!.publicOrigin?.origin, "https://flag.example");
  const result = options!.auth.exchange(
    "GET",
    "/?token=" + encodeURIComponent(options!.auth.token),
  );
  if (result.kind !== "redirect") assert.fail();
  assert.match(result.cookie, /; Secure;/);
});
test("the environment public origin is used and validated", async () => {
  const used = await startup([], {
    PATCHMILL_SERVE_PUBLIC_ORIGIN: "https://env.example",
  });
  assert.equal(used.options!.publicOrigin?.origin, "https://env.example");
  const empty = await startup([], { PATCHMILL_SERVE_PUBLIC_ORIGIN: "" });
  assert.equal(empty.options!.publicOrigin, undefined);
  const bad = await startup([], {
    PATCHMILL_SERVE_PUBLIC_ORIGIN: "https://env.example/x",
  });
  assert.equal(bad.code, 1);
  assert.equal(bad.options, undefined);
  assert.equal(bad.sourceCalls, 0);
  assert.deepEqual(bad.out, []);
  assert.deepEqual(bad.err, [
    "PATCHMILL_SERVE_PUBLIC_ORIGIN must be an http or https origin such as https://board.example, with no path, query, fragment or user info.",
  ]);
});
