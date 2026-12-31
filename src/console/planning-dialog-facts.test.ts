import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { PhaseLaunch } from "../kernel/launch.ts";
import { runCommand } from "../process/command.ts";
import { collectPlanningDialogFacts } from "./planning-dialog-facts.ts";

const SPEC = "docs/specs/2026-11-02-issue-6-persist-polls-design.md";

async function worktree(t: TestContext, files: Record<string, string>) {
  const dir = await fs.mkdtemp(join(tmpdir(), "planning-dialog-facts-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  for (const [path, body] of Object.entries(files)) {
    await fs.mkdir(join(dir, path, ".."), { recursive: true });
    await fs.writeFile(join(dir, path), body);
  }
  for (const args of [
    ["init", "-q"],
    ["add", "."],
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-qm",
      "spec",
    ],
  ])
    assert.equal((await runCommand("git", args, { cwd: dir })).code, 0);
  return {
    phase: "planning",
    envelope: "plan",
    promptPath: "p",
    worktree: dir,
    skillPath: "s",
    sessionDir: dir,
    logPath: "l",
    aggregateLogPath: "a",
    planningReview: {
      issue: { number: 6, title: "Persist polls locally" },
      stage: "spec",
      branch: "agent/issue-6--spec",
      specsDir: "docs/specs",
      plansDir: "docs/plans",
    },
  } satisfies PhaseLaunch;
}

// The approval dialog must not offer an explainer or show-me page as the mockup.
test("the Mockup line skips spec explainer and show-me pages", async (t) => {
  const explainer = "2026-11-02-issue-6-persist-polls-design-explainer.html";
  const showMe = "2026-11-02-issue-6-persist-polls-design-show-me.html";
  const withMockup = await worktree(t, {
    [SPEC]: `[Explainer](${explainer}) and [Mockup](../mockups/x.html)`,
    [`docs/specs/${explainer}`]: "<p>e</p>",
    "docs/mockups/x.html": "<p>m</p>",
  });
  assert.equal(
    (await collectPlanningDialogFacts(withMockup))?.mockupPath,
    "docs/mockups/x.html",
  );
  const withoutMockup = await worktree(t, {
    [SPEC]: `[Explainer](${explainer}) and [Show me](${showMe})`,
    [`docs/specs/${explainer}`]: "<p>e</p>",
    [`docs/specs/${showMe}`]: "<p>d</p>",
  });
  assert.equal(
    (await collectPlanningDialogFacts(withoutMockup))?.mockupPath,
    undefined,
  );
});

test("the system design page beside the spec is listed, and is not the mockup", async (t) => {
  const page = "2026-11-02-issue-6-persist-polls-system-design-page.html";
  const parent = "2026-10-01-issue-5-polls-system-design-page.html";
  const spec = `[System design page](${page}) and [Parent design](${parent})`;
  const parentPage = { [`docs/specs/${parent}`]: "<p>p</p>" };
  const withPage = await collectPlanningDialogFacts(
    await worktree(t, {
      [SPEC]: spec,
      [`docs/specs/${page}`]: "<p>d</p>",
      ...parentPage,
    }),
  );
  // The version is the page's own content, as "git hash-object" prints it.
  assert.deepEqual(withPage?.design, {
    path: `docs/specs/${page}`,
    version: "cb10400",
  });
  assert.equal(withPage?.mockupPath, undefined);
  const withoutPage = await collectPlanningDialogFacts(
    await worktree(t, { [SPEC]: spec, ...parentPage }),
  );
  assert.equal(withoutPage?.design, undefined);
});

test("a page with the older name is listed, and the current name wins", async (t) => {
  const older = "2026-11-02-issue-6-persist-polls-design-page.html";
  const current = "2026-11-02-issue-6-persist-polls-system-design-page.html";
  const files = {
    [SPEC]: `[Design page](${older})`,
    [`docs/specs/${older}`]: "<p>old</p>",
  };
  const facts = await collectPlanningDialogFacts(await worktree(t, files));
  assert.equal(facts?.design?.path, `docs/specs/${older}`);
  assert.equal(facts?.mockupPath, undefined);
  const both = await collectPlanningDialogFacts(
    await worktree(t, { ...files, [`docs/specs/${current}`]: "<p>new</p>" }),
  );
  assert.equal(both?.design?.path, `docs/specs/${current}`);
});
