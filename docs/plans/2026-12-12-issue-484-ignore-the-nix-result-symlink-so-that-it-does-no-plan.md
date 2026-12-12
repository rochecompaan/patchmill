# Ignore the Nix result symlink Implementation Plan

> **For agentic workers:** Execute this plan inline with the sibling
> `executing-plans` skill. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ignore root-level `result` and `result-*` symlinks, so that a
`nix build` in an issue worktree does not block cleanup.

**Architecture:** One new block in `.gitignore`. No code changes.

**Tech Stack:** Git ignore rules.

**Spec:**
[`docs/specs/2026-12-12-issue-484-ignore-the-nix-result-symlink-so-that-it-does-no-design.md`](../specs/2026-12-12-issue-484-ignore-the-nix-result-symlink-so-that-it-does-no-design.md)

**Inputs:** the spec above and its inline visual explanation. There are no
mockups or linked visualizations.

## Global Constraints

- Patterns: exactly `/result` and `/result-*`, anchored to the repository root.
- Do not change `AGENTS.md`, the scripts, or the cleanup code.
- No automated test (Testing Value Gate: static configuration). Verify by
  inspection.

## Review Focus

- A nested file named `result` (for example `tmpcheck/result`) stays visible to
  `git status`. Covered by Task 1, Step 3.
- A `result-dev` symlink from a multi-output build is ignored. Covered by Task
  1, Step 2.

---

### Task 1: Add the ignore rules

**Files:**

- Modify: `.gitignore` (after the `# Devenv` block)

- [ ] **Step 1: Add the block**

```gitignore
# Nix build output
/result
/result-*
```

- [ ] **Step 2: Verify that root symlinks are ignored**

Run:
`ln -s /nix/store result && ln -s /nix/store result-dev && git status --short && git check-ignore -v result result-dev`

Expected: `git status --short` shows only `M .gitignore`. `git check-ignore -v`
prints one line for each path. The `result` line names the `/result` rule, and
the `result-dev` line names the `/result-*` rule.

- [ ] **Step 3: Verify that nested files stay visible**

Run: `mkdir -p tmpcheck && touch tmpcheck/result && git status --short`

Expected: the output contains `?? tmpcheck/`.

- [ ] **Step 4: Clean up the test files**

Run: `rm result result-dev && rm -r tmpcheck && git status --short`

Expected: only `M .gitignore`.

- [ ] **Step 5: Run the repository checks**

Run: `npm run lint`

Expected: exit code 0.

- [ ] **Step 6: Commit**

```bash
git add .gitignore
git commit -m "fix(git): ignore the Nix result symlink"
```

## Visual explanation

There is one task. Its steps run in this order:

```text
Task 1: .gitignore
  add /result and /result-*
  check root symlinks are ignored
  check nested result stays visible
  remove test files
  npm run lint
  commit
```

## Planning review

### Pass 1: combined spec and plan review

- **Scope:** this plan, combined with
  `docs/specs/2026-12-12-issue-484-ignore-the-nix-result-symlink-so-that-it-does-no-design.md`.
- **Reviewer:** `reviewer`, model `claude-bridge/claude-opus-5-5`, thinking
  `high`, base `9403b30c26e3f45ac17a30986387d5c883a7e34f`.
- **Reviewed body SHA-256:**
  `83571f3bd71bc67fe41ad3feafd1e1e1ce6b743ce76499732c00696b7ec9b6ee`
- **Specification body SHA-256:**
  `56f4529e59995284967db44d08b986064c85cd9cd83666619a68474e3d6f9657` (after the
  accepted spec suggestions; they do not affect the plan).
- **Survey:** every command is valid, and the expected outputs match a
  throwaway-repository run. `npm run lint` exists. Step 2 expects only
  `M .gitignore` because the planning documents are committed first. No
  automated test meets the Testing Value Gate.
- **Findings:** none for the plan. Spec findings S1 and S2 are in the spec's
  record.
- **Inspection limits:** no real `nix build`. Full `npm run lint` not run by the
  reviewer.
- **Confirmation:** not required (no blockers).
- **Final body SHA-256:**
  `83571f3bd71bc67fe41ad3feafd1e1e1ce6b743ce76499732c00696b7ec9b6ee`
- **Outcome:** `ready`
