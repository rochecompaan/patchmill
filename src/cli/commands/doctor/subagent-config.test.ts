import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { checkSubagentConfig } from "./subagent-config.ts";

async function fixture(t: TestContext, content?: string) {
  const agentDir = await mkdtemp(join(tmpdir(), "patchmill-subagent-config-"));
  t.after(() => rm(agentDir, { recursive: true, force: true }));
  const file = join(agentDir, "extensions/subagent/config.json");
  if (content !== undefined) {
    await mkdir(join(agentDir, "extensions/subagent"), { recursive: true });
    await writeFile(file, content);
  }
  return { agentDir, file };
}

test("no config file, and a config with current keys, pass", async (t) => {
  for (const content of [undefined, '{ "timeoutMs": 1000 }']) {
    const f = await fixture(t, content);
    assert.deepEqual(await checkSubagentConfig(f.agentDir), { ok: true });
  }
});

test("removed keys fail by name and stay in the file", async (t) => {
  const content = '{ "waitTool": true, "toolActivation": "x" }';
  const f = await fixture(t, content);
  const result = await checkSubagentConfig(f.agentDir);
  assert.ok(!result.ok);
  for (const part of [f.file, "toolActivation", "waitTool"])
    assert.ok(result.message.includes(part), result.message);
  assert.doesNotMatch(result.message, /toolDescriptionMode/);
  assert.equal(await readFile(f.file, "utf8"), content);
});

test("a file that is not a JSON object fails", async (t) => {
  for (const [content, message] of [
    ["{", /Invalid JSON/],
    ["[]", /JSON object/],
  ] as const) {
    const f = await fixture(t, content);
    const result = await checkSubagentConfig(f.agentDir);
    assert.ok(!result.ok);
    assert.match(result.message, message);
    assert.ok(result.message.includes(f.file));
  }
});
