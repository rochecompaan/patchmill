# Check and sync the installed skill pack Implementation Plan

> **For agentic workers:** Execute this plan inline with the `executing-plans`
> skill. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `npm run skills:sync` refreshes `.patchmill/skills` from its sources,
and `npm run skills:check` (a CI step) fails when the installed copy drifts.

**Architecture:** The new module `scripts/skill-pack-lib.mjs` owns the sync and
the check. Both call `installSkills` from the checkout's own installer: the sync
into `.patchmill/skills`, the check into a temporary directory that it then
compares with `.patchmill/skills`. `scripts/skill-pack.mjs` is the command-line
entry point. `scripts/update-superpowers.mjs` reuses the check.

**Tech Stack:** Node 24 ES modules (`.mjs`, with type stripping for the `.ts`
installer), `node:test`.

**Spec:**
[`docs/specs/2026-12-07-issue-480-check-that-the-installed-skill-pack-matches-skil-design.md`](../specs/2026-12-07-issue-480-check-that-the-installed-skill-pack-matches-skil-design.md)

## Plan inputs

- The spec above, including its `## Visual explanation`.
- Issue #480.
- No spec explainer: the maintainer did not want one.

## Global Constraints

- The skill directory is always the relative path `.patchmill/skills`. The
  package root is always the resolved `rootDir`.
- The module loads `installSkills` from
  `<rootDir>/src/cli/commands/init/skill-installer.ts`, not from its own
  checkout.
- Problem lines, exactly (spec table): `missing: <path>`,
  `content differs: <path>`, `mode differs: <path>`,
  `not in the skill manifest: <path>`, `manifest is missing or invalid`,
  `manifest source differs: <key> <old> -> <new>`,
  `manifest hash differs: <path>`, `stale manifest entry: <path>`.
- Error message: first line
  `Installed skill files in .patchmill/skills do not match the skill pack:`,
  then `- <line>` per problem, last line
  `Run npm ci and npm run skills:sync, then review git diff -- .patchmill/skills.`
- CLI output: `Skill pack is already in sync.`,
  `Skill pack synced: <written> written, <unchanged> unchanged, <removed> removed.`
  plus `Review git diff -- .patchmill/skills.`, `Skill pack is in sync.`, and
  usage `Usage: node scripts/skill-pack.mjs sync|check`.
- Paths in problem lines use `/` separators and are relative to
  `.patchmill/skills`. Path-less lines come first. Other lines are sorted by
  path with `localeCompare` (the manifest order), then by line text.
- The check ignores `installedAt` and never writes to `rootDir`.
- `manifest is missing or invalid` covers a missing file, invalid JSON, and JSON
  without a `sources` object and a `files` array. Then the check skips the other
  manifest lines.
- `patchmill skills update` and `installSkills` do not change.

## Review Focus

- A relative `rootDir` (the #468 failure): both functions must resolve it and
  write nothing outside the fixture. Task 1 tests it.
- A repeated sync: it must not touch `installedAt`, so a no-op sync gives a
  clean `git diff`. Task 1 tests it.
- A check that fails half-way: the temporary directory must still go away, and
  the installed copy must stay unchanged. Task 1 tests the unchanged copy; the
  `finally` block covers the removal.
- A stray file in a nested directory: the sync must delete the file and the
  directories it leaves empty, but not `.patchmill/skills` itself. Task 1 tests
  it.
- The Superpowers upgrade messages: the existing regexes in
  `scripts/update-superpowers.test.mjs` must still match. Task 2 runs them
  unchanged.

---

### Task 1: Shared sync and check module

**Files:**

- Create: `scripts/skill-pack-fixture.mjs` (test helper, not matched by the
  `scripts/*.test.mjs` glob)
- Create: `scripts/skill-pack-lib.mjs`
- Test: `scripts/skill-pack-lib.test.mjs`
- Modify: `scripts/update-superpowers.test.mjs` (`createFixture` uses the
  helper)

**Interfaces:**

- Produces:
  - `writeSkillPackSources(root: string, versions: { superpowers: string }): Promise<void>`
    in the fixture helper. It copies `src/cli/commands/init/skill-installer.ts`,
    `src/cli/commands/skills/main.ts` and `src/package-root.ts` from this
    checkout into `root`. It writes the fake sources that `createFixture` writes
    today: `skills/<name>/SKILL.md` and `skills/<name>/references/example.md`
    for the Patchmill, Superpowers and Simple English lists,
    `node_modules/<pkg>/package.json` with versions (`superpowers` from the
    argument, `simple-english` `1.0.0`, `mattpocock-skills` `1.3.2`), and the
    Matt Pocock `LICENSE` and two engineering skills. The caller writes the root
    `package.json`.
  - `syncSkillPack(rootDir: string): Promise<{ written: number; unchanged: number; removed: number }>`
  - `skillPackProblems(rootDir: string): Promise<string[]>`
  - `assertSkillPackInSync(rootDir: string): Promise<void>`

- [ ] **Step 1: Move the fixture sources into the helper**

Replace the source-writing part of `createFixture` in
`scripts/update-superpowers.test.mjs` with
`writeSkillPackSources(fixture, { superpowers: currentVersion })`. Keep its
lockfiles, notices, `nix/package.nix` and root `package.json`.

Run:
`GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 node --test scripts/update-superpowers.test.mjs`
Expected: PASS.

- [ ] **Step 2: Write the failing tests**

`scripts/skill-pack-lib.test.mjs` creates a fixture per test: `mkdtemp`, root
`package.json` `{ "type": "module", "version": "0.1.0" }`, then
`writeSkillPackSources(root, { superpowers: "6.0.3" })`, then
`syncSkillPack(root)`. Remove it in `finally`. Tests:

- `sync installs a pack that the check accepts`: `skillPackProblems(root)`
  deep-equals `[]`. A second `syncSkillPack` returns `written: 0` and
  `removed: 0`, and the manifest bytes are unchanged.
- `check reports edited, missing and extra installed files`: write `"edited\n"`
  to `.patchmill/skills/brainstorming/SKILL.md`, remove
  `.patchmill/skills/writing-plans/references/example.md`, write
  `.patchmill/skills/brainstorming/extra/stray.md`. Problems deep-equal
  `["not in the skill manifest: brainstorming/extra/stray.md", "content differs: brainstorming/SKILL.md", "missing: writing-plans/references/example.md"]`.
  Then `syncSkillPack` returns `removed: 1`, problems are `[]`, and
  `brainstorming/extra` does not exist.
- `check reports a source edit without a sync`: write `"changed\n"` to
  `skills/patchmill-label/SKILL.md`. Problems deep-equal
  `["content differs: patchmill-label/SKILL.md", "manifest hash differs: patchmill-label/SKILL.md"]`.
- `check reports manifest drift`: (a) set one `files[].sha256` to `"0"` in the
  manifest, expect `manifest hash differs: <path>`; (b) add a files entry
  `{ path: "gone.md", sha256: "0" }`, expect `stale manifest entry: gone.md`;
  (c) write `"{"`, then `"null"`, then `"{}"` to the manifest; each time the
  problems deep-equal `["manifest is missing or invalid"]` (the files still
  match, and the other manifest lines are skipped).
- `check reports a changed source version`: write
  `node_modules/superpowers/package.json` with version `6.2.0`. Problems include
  `manifest source differs: superpowers 6.0.3 -> 6.2.0`.
- `check reports a changed executable bit`: `chmod` an installed file to
  `0o755`. Problems deep-equal `["mode differs: <path>"]`.
- `check does not write to the repository`: after edits from the second test,
  `snapshotTrackedPaths(root, ["."])` from `scripts/tracked-files.mjs` is equal
  before and after `skillPackProblems`.
- `a relative root works`: call both functions with
  `relative(process.cwd(), root)`. Problems are `[]`, and no `home` directory
  exists below `root` or `process.cwd()` that did not exist before.
- `assertSkillPackInSync throws the full report`: after one edit, it rejects
  with a message that equals the three-part message from Global Constraints.

Run:
`GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 node --test scripts/skill-pack-lib.test.mjs`
Expected: FAIL, the module does not exist.

- [ ] **Step 3: Implement `scripts/skill-pack-lib.mjs`**

- Resolve `rootDir` with `path.resolve`. Load the installer with
  `import(pathToFileURL(join(root, "src/cli/commands/init/skill-installer.ts")).href)`.
- `syncSkillPack`:
  `installSkills({ repoRoot: root, skillDir: ".patchmill/skills", packageRoot: root })`,
  then read the manifest, delete each file below `.patchmill/skills` that is not
  listed and is not `patchmill-skill-pack.json`, then remove empty directories
  bottom-up (never `.patchmill/skills` itself).
- `skillPackProblems`: `mkdtemp` in `os.tmpdir()`, `installSkills` with
  `repoRoot` set to it, then compare. Walk both trees into
  `Map<path, { sha256, exec: mode & 0o111 }>` without the manifest. Compare the
  maps, then the installed manifest's `sources` (per key) and `files` with the
  expected manifest. Remove the temporary directory in `finally`.
- `assertSkillPackInSync`: throw `new Error(message)` when the list is not
  empty.

- [ ] **Step 4: Run the tests**

Run the Step 2 command. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add scripts/skill-pack-fixture.mjs scripts/skill-pack-lib.mjs \
  scripts/skill-pack-lib.test.mjs scripts/update-superpowers.test.mjs
git commit -m "feat(scripts): add skill pack sync and check module"
```

### Task 2: Command-line script and Superpowers reuse

**Files:**

- Create: `scripts/skill-pack.mjs`
- Modify: `package.json` (`scripts`)
- Modify: `scripts/update-superpowers.mjs` (`assertSynchronizedRepository`)

**Interfaces:**

- Consumes: `syncSkillPack`, `assertSkillPackInSync` from Task 1.
- Produces: `npm run skills:sync`, `npm run skills:check`.

- [ ] **Step 1: Write `scripts/skill-pack.mjs`**

Shebang `#!/usr/bin/env node`. `rootDir` is
`dirname(dirname(fileURLToPath(import.meta.url)))`. Dispatch on
`process.argv.slice(2)`; outputs and exit codes as in Global Constraints. Catch
errors, print `error.message` to stderr, set `process.exitCode = 1`.

- [ ] **Step 2: Add the npm scripts**

```json
"skills:sync": "node scripts/skill-pack.mjs sync",
"skills:check": "node scripts/skill-pack.mjs check"
```

- [ ] **Step 3: Reuse the check in the Superpowers upgrade**

In `assertSynchronizedRepository`, keep the lockfile and notice checks and add
`if (metadata.sources?.superpowers !== expectedVersion) throw new Error(...)`
with the old message text
`Skill manifest source superpowers must match installed version <v> and target`.
Replace the pack walk, the hash comparison and the unlisted-file scan with
`await assertSkillPackInSync(rootDir)`. Remove imports that become unused. In
`scripts/update-superpowers.test.mjs`, change the `/manifest|files/i`
expectation of the omitted upstream file (about line 273) to
`/manifest hash differs/`, and the one for the removed manifest entry in the
design-resource test (about line 313) to
`/manifest hash differs: codebase-design\/DEEPENING\.md/`. In the same test,
give the damage/remove loop's bare `assert.rejects(validate())` (about lines
291-301) the expectation `/content differs|missing:/`.

- [ ] **Step 4: Verify**

Run:
`GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 node --test scripts/update-superpowers.test.mjs scripts/skill-pack-lib.test.mjs`
Expected: PASS. Only the three tightened expectations changed.

Run from a subdirectory: `cd src && node ../scripts/skill-pack.mjs check`.
Expected: same result as `npm run skills:check` from the root. Run
`node scripts/skill-pack.mjs nope`. Expected: usage line, exit 1.

- [ ] **Step 5: Commit**

```bash
git add scripts/skill-pack.mjs package.json scripts/update-superpowers.mjs \
  scripts/update-superpowers.test.mjs
git commit -m "feat(scripts): add skills:sync and skills:check"
```

### Task 3: CI gate, agent rule and current drift

**Files:**

- Modify: `.github/workflows/ci.yml`
- Modify: `AGENTS.md`
- Modify (only if drifted): `.patchmill/skills/**`

- [ ] **Step 1: Repair current drift**

Run `npm ci` in this worktree, so that the sync does not use the parent
checkout's `node_modules`. Then run `npm run skills:check`. If it fails, run
`npm run skills:sync`, review `git diff -- .patchmill/skills`, and check that
every change comes from `skills/` or the pinned packages. Then
`npm run skills:check` passes. Commit the repair now:
`git add .patchmill/skills && git commit -m "chore(skills): sync the installed skill pack"`
(skip when nothing changed).

- [ ] **Step 2: Add the CI step**

In the `node` job, directly after `Install dependencies`:

```yaml
- name: Check installed skill pack
  run: npm run skills:check
```

- [ ] **Step 3: Add the agent rule**

Insert the spec's `AGENTS.md` bullet directly below the skill-pack rule in
`## Verification`.

- [ ] **Step 4: Manual drift test**

Add a line to `skills/patchmill-label/SKILL.md`. `npm run skills:check` exits 1
with `content differs: patchmill-label/SKILL.md` and
`manifest hash differs: patchmill-label/SKILL.md`. `npm run skills:sync`, then
`npm run skills:check` exits 0. Then
`git restore skills/patchmill-label/SKILL.md .patchmill/skills` (the sync
rewrote `installedAt`; the Step 1 repair is already committed).
`npm run skills:check` exits 0 and `git status` shows no change in `skills/` or
`.patchmill/skills`.

- [ ] **Step 5: Commit**

```bash
git add .github/workflows/ci.yml AGENTS.md
git commit -m "ci: check the installed skill pack"
```

## Verification

- `npm test`, `npm run lint` and `npm run skills:check` pass.
- No npm dependency changes, so the Nix build is not required. The new test runs
  in `npm test` without `.patchmill/`, because it uses a fixture.

## Visual explanation

Task order and what each task owns:

```text
Task 1  scripts/skill-pack-lib.mjs  (+ fixture helper, tests)
  │       syncSkillPack · skillPackProblems · assertSkillPackInSync
  ▼
Task 2  scripts/skill-pack.mjs + npm scripts
  │       update-superpowers.mjs → assertSkillPackInSync
  ▼
Task 3  npm ci → repair drift (npm run skills:sync), commit
          ci.yml step · AGENTS.md rule · manual drift test
```

## Planning review

### Review 1 (combined: spec and plan)

- Scope: the spec and the plan together, at the start of implementation (no
  gate).
- Reviewer: `reviewer`, model `claude-bridge/claude-opus-5-5`, thinking `high`.
  Base revision `119d2f0` (`origin/main`). Documents at `e4cacbb`.
- Reviewed body SHA-256: spec
  `491978ae459870fe9f72a0390de872ffba27939df3c0955396f551421f25354b`, plan
  `fe48d05cfa495c9e9466847093929853049b4688109bfa439a1e39d791aa9e74`. The plan
  was compared with spec `491978ae…`.
- Survey: `installSkills` alone decides what the pack contains, and it rewrites
  `installedAt` when `files` or `sources` change. `patchmill skills update`
  refuses on hash drift. `assertSynchronizedRepository` already loads the
  installer from `<rootDir>`. The Nix build runs `npm test` without
  `.patchmill/`. A simulated check found only 5 stale files from the parent
  checkout's `node_modules`.
- Findings:
  - B1 (blocker, plan and spec): the manual drift test expected a clean
    `git status`, but each sync rewrites `installedAt`, and Task 3 committed
    `.patchmill/skills`. **Accepted:** Task 3 Step 1 commits the drift repair
    first; the test ends with
    `git restore skills/patchmill-label/SKILL.md .patchmill/skills`; the Task 3
    commit no longer adds `.patchmill/skills`; the spec's Verification matches.
  - S1 (suggestion): a worktree without `node_modules` syncs from the parent
    checkout's packages. **Accepted:** the `AGENTS.md` bullet and the error hint
    name `npm ci` first. No realpath guard.
  - S2 (suggestion): the plan visual showed Task 3 after Task 1 only.
    **Accepted:** Task 1 → Task 2 → Task 3.
  - S3 (suggestion): JSON that is not a manifest object would crash the check.
    **Accepted:** `manifest is missing or invalid` covers it, the other manifest
    lines are skipped, and test (c) checks `{`, `null` and `{}`.
  - S4 (suggestion): the new header makes `/manifest|files/i` match any drift.
    **Accepted:** the expectations name specific problem lines.
- Inspection limits: no `npm test` or full lint (no `node_modules` in the
  worktree); the Superpowers 7.0.2 tarball was not downloaded.
- Confirmation (`1c9c760`): B1, S1, S2 and S3 confirmed. S4 was half wrong and
  caused N1.
  - N1 (blocker, plan Task 2 Step 3 and spec): the design-resource test at about
    line 313 removes only a manifest entry, so the only problem line is
    `manifest hash differs: codebase-design/DEEPENING.md`; the planned
    `/content differs|missing:/` would fail. **Accepted** after confirmation:
    that expectation is now
    `/manifest hash differs: codebase-design\/DEEPENING\.md/`, and the loop's
    bare `assert.rejects` gets `/content differs|missing:/`.
- Final body SHA-256: spec
  `275d56ad976750f89bbd9fa23639c486e7887beb462cf6bb45a827b34ac13c58`, plan
  `dada0a7586f9014e8f376255b52a1c779a1d77a7e6d3b16970e799f8e22de3f5`.
- Outcome after confirmation: `blocked`. The N1 correction came after the
  confirmation pass.
- Maintainer ruling (2026-12-08): the maintainer reviewed the N1 correction and
  accepted it without a new review. N1 disposition: **Accepted**, settled by
  maintainer ruling. The body hashes above are unchanged by this ruling.
- Outcome: `ready`.
