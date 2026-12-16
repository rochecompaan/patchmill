import assert from "node:assert/strict";
import { test } from "node:test";
import { parseServeArgs } from "./args.ts";
import { parsePublicOrigin } from "../../../web/request-policy.ts";
test("serve has strict host and port flags with loopback defaults", () => {
  assert.deepEqual(parseServeArgs([]), {
    host: "127.0.0.1",
    port: 4280,
    sample: false,
  });
  assert.deepEqual(parseServeArgs(["--sample", "--port", "5000"]), {
    host: "127.0.0.1",
    port: 5000,
    sample: true,
  });
  assert.deepEqual(parseServeArgs(["--host", "::1", "--port", "5000"]), {
    host: "::1",
    port: 5000,
    sample: false,
  });
  for (const args of [
    ["--port", "0"],
    ["--port", "1.5"],
    ["--port", "65536"],
    ["--port"],
    ["--port", "1e2"],
    ["--host", ""],
    ["--host", " "],
    ["--host", "http://localhost"],
    ["--port", "1", "--port", "2"],
    ["--sample", "--sample"],
    ["--sample", "true"],
    ["--wat"],
    ["extra"],
  ])
    assert.throws(() => parseServeArgs(args));
  for (const flag of ["--help", "-h", "help"])
    assert.equal(parseServeArgs([flag]), "help");
});

test("serve parses the control-plane flags", () => {
  assert.deepEqual(
    parseServeArgs([
      "--api-host",
      "0.0.0.0",
      "--api-port",
      "5001",
      "--db",
      "/tmp/cp.db",
      "--poll-interval",
      "30s",
    ]),
    {
      host: "127.0.0.1",
      port: 4280,
      sample: false,
      apiHost: "0.0.0.0",
      apiPort: 5001,
      db: "/tmp/cp.db",
      pollIntervalMs: 30_000,
    },
  );
  for (const args of [
    ["--api-host", "a", "--api-host", "b"],
    ["--api-host"],
    ["--api-host", "http://x"],
    ["--api-host", ""],
    ["--api-port", "0"],
    ["--api-port", "70000"],
    ["--db"],
    ["--db", ""],
    ["--poll-interval", "5s"],
    ["--poll-interval", "3"],
    ["--poll-interval", "25h"],
    ["--poll-interval"],
  ])
    assert.throws(() => parseServeArgs(args), undefined, args.join(" "));
});

test("serve parses --max-assignments-per-runner from 1 to 100", () => {
  assert.equal(
    (
      parseServeArgs(["--max-assignments-per-runner", "5"]) as {
        maxAssignmentsPerRunner?: number;
      }
    ).maxAssignmentsPerRunner,
    5,
  );
  for (const value of ["0", "101", "2.5", "x"])
    assert.throws(
      () => parseServeArgs(["--max-assignments-per-runner", value]),
      {
        message:
          "--max-assignments-per-runner must be a whole number from 1 to 100.",
      },
      value,
    );
});

test("serve parses --public-origin", () => {
  const flags = parseServeArgs(["--public-origin", "https://board.example"]);
  if (flags === "help") assert.fail();
  assert.deepEqual(
    flags.publicOrigin,
    parsePublicOrigin("https://board.example", "--public-origin"),
  );
  assert.throws(
    () => parseServeArgs(["--public-origin", "https://board.example/x"]),
    {
      message:
        "--public-origin must be an http or https origin such as https://board.example, with no path, query, fragment or user info.",
    },
  );
  assert.throws(
    () =>
      parseServeArgs([
        "--public-origin",
        "https://a.example",
        "--public-origin",
        "https://b.example",
      ]),
    { message: /^Use --sample, .*--public-origin URL/ },
  );
});
