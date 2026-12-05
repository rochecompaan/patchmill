import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { rawStreamWriter } from "./output.ts";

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
