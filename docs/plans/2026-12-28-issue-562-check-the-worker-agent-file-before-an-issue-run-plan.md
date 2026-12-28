# Worker Template Tool Test Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use the sibling `executing-plans`
> skill to implement this plan inline. Steps use checkbox (`- [ ]`) syntax for
> tracking.

**Goal:** A test fails when an agent template names a subagent tool that the
installed pi-subagents does not have.

**Architecture:** The existing instructions test scans a list of source files
for unknown subagent tool names. This plan adds the file with the agent
templates to that list. No product code changes.

**Tech Stack:** TypeScript, `node:test`.

**Spec:**
[design](../specs/2026-12-28-issue-562-check-the-worker-agent-file-before-an-issue-run-design.md)

## Plan inputs

- The spec, with its inline diagram. There is no mockup and no HTML companion.

## Global Constraints

- No check of the worker agent file when a run starts.
- No change to `doctor`, to `init`, or to when Patchmill writes the file.

## Review Focus

None. The change adds no runtime behavior and accepts no new input.

## Visual explanation

```diff
 src/pi/subagent-instructions.test.ts
   sources
     src/kernel/envelope.ts
+    src/cli/commands/init/agent-dir.ts   # worker and reviewer templates
     src/console/tools.ts
     src/kernel/fixtures/envelope-*.txt
```

---

### Task 1: Scan the agent templates

**Files:**

- Test: `src/pi/subagent-instructions.test.ts` (the `sources` array)
- Temporary change only: `src/cli/commands/init/agent-dir.ts`

**Interfaces:**

- Consumes: `SUBAGENT_TOOLS` from `src/pi/subagent-tools.ts`, unchanged.
- Produces: nothing for other tasks.

- [ ] **Step 1: Put the old fault back in the worker template**

In `IMPLEMENTATION_TEMPLATE`, temporarily change the `tools:` line to:

```text
tools: read, grep, find, ls, bash, edit, write, subagent, bg_wait, subagent_supervisor
```

- [ ] **Step 2: Show that the current test misses the fault**

Run: `node --test src/pi/subagent-instructions.test.ts`

Expected: PASS. This is the gap.

- [ ] **Step 3: Add the file to the list**

```ts
const sources = [
  "src/kernel/envelope.ts",
  "src/cli/commands/init/agent-dir.ts",
  "src/console/tools.ts",
  "src/kernel/fixtures/envelope-implementation.txt",
  "src/kernel/fixtures/envelope-planning.txt",
];
```

- [ ] **Step 4: Show that the test finds the fault**

Run: `node --test src/pi/subagent-instructions.test.ts`

Expected: FAIL. The output names `src/cli/commands/init/agent-dir.ts: bg_wait`
and `src/cli/commands/init/agent-dir.ts: subagent_supervisor`.

- [ ] **Step 5: Restore the template**

Remove the two names again. Then run
`git diff --exit-code src/cli/commands/init/agent-dir.ts`.

Expected: no output, exit code 0.

- [ ] **Step 6: Run the checks**

Run: `node --test src/pi/subagent-instructions.test.ts`, then `npm test`, then
`npm run lint`.

Expected: all pass.

- [ ] **Step 7: Commit**

```bash
git add src/pi/subagent-instructions.test.ts
git commit -m "test(subagents): check the tool names in the agent templates"
```

## Planning review

- **Scope:** the specification and the implementation plan of issue #562,
  together. This record is in the plan; the other document is the specification.
- **Reviewer:** agent `reviewer`, model `openai-codex/gpt-6.3-astra`, thinking
  `medium`, the configured model. Base revision
  `363a8bf46f1d4dff8063b553edd5fd76e8fb7851`.
- **Reviewed body SHA-256:** specification
  `ce50accae990fc667c1f175c7afe97b50f9b910f25a97cb197e5d979c11a2599`, plan
  `436ff95ece66362fd0af0814f99b483c92ac98dd1ec9c1f0a5a0a7e1efda8c30`.
- **Survey:** the reviewer confirmed the fault in the old template, the limit of
  the `doctor` check, and the gap in the test. No new module or interface is
  necessary.
- **Findings:** no blockers.
  - S1, the path of the worker agent file is a default: accepted. The
    specification says "by default".
  - S2, the test does not find each `subagent_…` name: accepted. The non-goals
    give the exact pattern and the exemption.
- **Confirmation:** not necessary, because there was no blocker.
- **Inspection limits:** read-only. The reviewer did not run the failing case,
  the full test suite, or lint, and did not read the sessions of #336 and #549.
- **Final body SHA-256:** specification
  `ab96f0d926eba7e58b88f7d2e4cfc82b9ad54b4d3d257583ba2ca7568f07ccf9`, plan
  `436ff95ece66362fd0af0814f99b483c92ac98dd1ec9c1f0a5a0a7e1efda8c30`.
- **Outcome:** `ready`.
