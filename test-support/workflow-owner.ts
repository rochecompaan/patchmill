/**
 * A process that holds the Issue lock and advances a run. The mode names the
 * point where it dies: `silent` holds the lock and never serves requests.
 */
import fs from "node:fs/promises";
import { basename, join } from "node:path";
import { mock } from "node:test";
import { acquireLock } from "../src/kernel/lock.ts";
import type { TrackedIssue } from "../src/kernel/workflow-state.ts";
import { runCommand } from "../src/process/command.ts";
import { createWorkflowEngine } from "../src/workflow/engine.ts";
import { scriptedParticipant, untilAborted } from "./workflow-fixture.ts";

const [repoRoot, mode] = process.argv.slice(2) as [string, string];
const dir = join(repoRoot, ".patchmill/runs/issue-1/workflow");
const die = () => process.kill(process.pid, "SIGKILL");

const { rename, writeFile } = fs;
mock.method(fs, "rename", async (from: string, to: string) => {
  await rename(from, to);
  if (mode === "after-take" && to.endsWith(".taken.json")) die();
  if (
    mode === "after-write" &&
    basename(to) === "state.json" &&
    (await fs.readFile(to, "utf8")).includes('"request"')
  )
    die();
});
mock.method(
  fs,
  "writeFile",
  async (...args: Parameters<typeof fs.writeFile>) => {
    if (mode === "before-answer" && String(args[0]).includes(".answer.")) die();
    await writeFile(...args);
  },
);

const lock = await acquireLock(join(dir, "../lock"));
// Garbage collection closes an unused handle, which releases the lock. The
// timer keeps the lock in use, and keeps this process alive.
setInterval(() => void lock.path, 60_000);
process.on("disconnect", die);
if (mode === "silent") {
  process.send!("ready");
} else {
  let status: TrackedIssue["status"] = "ready";
  const { participant } = scriptedParticipant({
    wait: [
      async (_step, signal) => {
        process.send!("ready");
        await untilAborted(signal);
        return "leave";
      },
    ],
  });
  await createWorkflowEngine({
    dir,
    repoRoot,
    issue: 1,
    facts: { host: "github-gh", repo: "fixture/repo", base: "main" },
    interactive: false,
    participant,
    runner: runCommand,
    workflowState: {
      sync: async () => {},
      openIssues: async () => [],
      issue: async () => ({ status }) as TrackedIssue,
      async setStatus(_n, update) {
        status = update.status;
        return [];
      },
    },
    trusted: [],
    runnerIdentity: { name: "owner", instanceId: "o-1" },
    timeoutMinutes: 1,
    now: () => new Date(),
    report: () => {},
  }).advance();
}
