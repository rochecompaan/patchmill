import assert from "node:assert/strict";
import { test } from "node:test";
import { EventEmitter } from "node:events";
import { HELP_TEXT, createCliMain, rawStreamWriter } from "./main.ts";

test("createCliMain prints help for the skills-first commands", async () => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const main = createCliMain(new Map(), {
    stdout: (line) => stdout.push(line),
    stderr: (line) => stderr.push(line),
  });

  assert.equal(await main(["--help"]), 0);
  assert.deepEqual(stdout, [HELP_TEXT]);
  assert.deepEqual(stderr, []);
  assert.match(HELP_TEXT, /release/);
  assert.match(HELP_TEXT, /skills/);
  assert.doesNotMatch(HELP_TEXT, /set-spec/);
  assert.match(HELP_TEXT, /^\s+run\s+Triage and run issues until stopped\./m);
});

test("createCliMain reports unknown commands with help", async () => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const main = createCliMain(new Map(), {
    stdout: (line) => stdout.push(line),
    stderr: (line) => stderr.push(line),
  });

  assert.equal(await main(["queue"]), 1);
  assert.deepEqual(stdout, []);
  assert.deepEqual(stderr, ["Unknown command: queue", HELP_TEXT]);
});

test("createCliMain dispatches version with remaining arguments", async () => {
  const calls: string[][] = [];
  const main = createCliMain(
    new Map([
      [
        "version",
        async (args) => {
          calls.push(args);
          return 17;
        },
      ],
    ]),
  );

  assert.equal(await main(["version", "--verbose"]), 17);
  assert.deepEqual(calls, [["--verbose"]]);
});

test("a raw terminal write that fails later stops rewrites, not the process", async () => {
  // A closed terminal reports EIO after write() returns, as an error event.
  const writes: string[] = [];
  const stream = Object.assign(new EventEmitter(), {
    write(text: string, done?: (error?: Error | null) => void) {
      writes.push(text);
      const error = Object.assign(new Error("write EIO"), { code: "EIO" });
      setImmediate(() => {
        done?.(error);
        stream.emit("error", error);
      });
      return true;
    },
  });
  const write = rawStreamWriter(stream);
  write("\rbeat 1");
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  write("\rbeat 2");
  assert.deepEqual(writes, ["\rbeat 1"]);
});
