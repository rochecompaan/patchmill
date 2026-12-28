import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { SUBAGENT_TOOLS } from "./subagent-tools.ts";

const rootDir = join(dirname(fileURLToPath(import.meta.url)), "../..");
const TOOL_NAME = /\b(bg_wait|subagents_enable|subagent_[a-z_]+)\b/g;
/** Not a tool: the message type of a child's question. */
const MESSAGE_TYPES = ["subagent_supervisor_request"];

const skills = readdirSync(join(rootDir, "skills"), { recursive: true })
  .map(String)
  .filter((name) => name.endsWith(".md"))
  .map((name) => join("skills", name));
const sources = [
  "src/kernel/envelope.ts",
  "src/cli/commands/init/agent-dir.ts",
  "src/console/tools.ts",
  "src/kernel/fixtures/envelope-implementation.txt",
  "src/kernel/fixtures/envelope-planning.txt",
];

/** The fenced blocks and the inline code of a Markdown file. */
function markdownCode(text: string): string {
  const blocks: string[] = [];
  const prose = text.replace(/^ *(`{3,})[\s\S]*?^ *\1/gm, (block) => {
    blocks.push(block);
    return "";
  });
  return [...blocks, ...(prose.match(/`[^`]+`/g) ?? [])].join("\n");
}

test("instructions name only tools that pi-subagents has", () => {
  assert.ok(skills.length > 0);
  const wrong = new Set<string>();
  for (const file of [...skills, ...sources]) {
    const text = readFileSync(join(rootDir, file), "utf8");
    const code = file.endsWith(".md") ? markdownCode(text) : text;
    for (const [name] of code.matchAll(TOOL_NAME))
      if (!SUBAGENT_TOOLS.includes(name) && !MESSAGE_TYPES.includes(name))
        wrong.add(`${file}: ${name}`);
    if (/subagent\(\{\s*action:/.test(text))
      wrong.add(`${file}: subagent({ action: … })`);
  }
  assert.deepEqual([...wrong], []);
});
