# Check and sync this repository's installed skill pack

Issue: [#480](https://github.com/rochecompaan/patchmill/issues/480)

## Intent

This repository uses its own skill pack. The pack is installed in
`.patchmill/skills`, and git tracks it. The sources of the pack are:

- the Patchmill skills in `skills/`;
- the upstream skills in the pinned npm packages `superpowers`, `simple-english`
  and `mattpocock-skills`.

The manifest `.patchmill/skills/patchmill-skill-pack.json` records the source
versions and the SHA-256 hash of each installed file.

Nothing makes sure that the installed copy agrees with its sources. When a
change edits `skills/` and does not refresh the installed copy, these problems
occur:

- `patchmill skills update` refuses, because the installed files do not match
  the manifest hashes (#469, then blocker B-N4 in #468).
- Agents improvise a refresh. In #468, a worker called `installSkills(...)`
  directly. With relative paths it failed with `ERR_INVALID_ARG_VALUE`. With an
  absolute `skillDir` it wrote files under `./home`.

After this change:

- `npm run skills:sync` refreshes `.patchmill/skills` from its sources with the
  correct paths.
- `npm run skills:check` fails when `.patchmill/skills` does not agree with its
  sources or with the manifest. CI runs it on each pull request and push to
  `main`.
- `AGENTS.md` names both scripts next to the skill-pack verification rule.

## Current behavior

- `installSkills` in `src/cli/commands/init/skill-installer.ts` copies each
  selected skill directory into `join(repoRoot, skillDir)`. It writes the
  manifest only when the files or sources change. It never deletes files.
  - It calls `createRequire(join(packageRoot, "package.json"))`. A relative
    `packageRoot` makes this call throw `ERR_INVALID_ARG_VALUE`.
  - It joins `repoRoot` and `skillDir`. An absolute `skillDir` therefore becomes
    a path below `repoRoot`, for example `./home/...`.
- `patchmill skills update` (`src/cli/commands/skills/main.ts`) refuses when an
  installed file differs from its manifest hash. This protects user edits in
  other projects. In this repository, the installed copy is generated, so the
  refusal blocks the refresh after a source edit. When it runs, it deletes files
  that the old manifest lists and the new manifest does not.
- `assertSynchronizedRepository` in `scripts/update-superpowers.mjs` already
  compares the manifest, the upstream sources and the installed files. Only the
  Superpowers upgrade workflow runs it.
- `.github/workflows/ci.yml` does not compare this repository's installed copy
  with its sources. `scripts/smoke-packed-artifact.mjs` only checks that
  `patchmill init` installs skills in a temporary project.
- The Nix package source does not contain `.patchmill/`, and the Nix build runs
  `npm test`. `bin/release-config.test.ts` skips its skill-pack test for this
  reason.

## Decision

### Source of truth

In this repository, the sources are the source of truth, and `.patchmill/skills`
is generated output. A difference between the installed copy and the sources is
always drift. It is never a local customization.

### Shared module `scripts/skill-pack-lib.mjs`

One module owns the sync and the check. Its interface:

```ts
/** Refresh <rootDir>/.patchmill/skills from the sources of <rootDir>. */
export declare function syncSkillPack(
  rootDir: string,
): Promise<{ written: number; unchanged: number; removed: number }>;

/** Return one line per difference. An empty list means "in sync". */
export declare function skillPackProblems(rootDir: string): Promise<string[]>;

/** Throw an Error with the full report when skillPackProblems is not empty. */
export declare function assertSkillPackInSync(rootDir: string): Promise<void>;
```

Rules that callers can rely on:

- `rootDir` is the repository root. It can be relative. The module resolves it
  to an absolute path before it uses it.
- The module loads `installSkills` from
  `<rootDir>/src/cli/commands/init/skill-installer.ts`. It uses `rootDir` as the
  package root. Thus `skills/`, the skill lists and the upstream packages always
  come from the same checkout. `assertSynchronizedRepository` uses the same
  pattern, and the Superpowers upgrade fixtures depend on it.
- The module always passes the relative `skillDir` `.patchmill/skills` to
  `installSkills`. Callers cannot give another path.
- Only the module calls `installSkills` for this repository. Agents use the npm
  scripts.

#### Sync

`syncSkillPack`:

1. Calls
   `installSkills({ repoRoot: rootDir, skillDir: ".patchmill/skills", packageRoot: rootDir })`.
   This overwrites edited files and rewrites the manifest when the files or the
   sources change.
2. Deletes each file below `.patchmill/skills` that the new manifest does not
   list, except the manifest itself. Then it deletes the directories that are
   empty after this.
3. Returns the counts from `installSkills` and the number of deleted files.

The sync does not refuse when it finds edited files. It is idempotent. A second
run writes no file, and it does not change `installedAt` in the manifest.

#### Check

`skillPackProblems`:

1. Installs the pack into a new temporary directory with the same sources. This
   is the expected pack. Thus the check and the sync cannot disagree about what
   the pack contains.
2. Compares the expected pack with `<rootDir>/.patchmill/skills`.
3. Deletes the temporary directory, also when the comparison fails.

The check never writes to `<rootDir>`. It reports these differences, one line
each. Lines without a path come first. The other lines are sorted by path with
`localeCompare`, as in the manifest, then by line text:

| Line                                            | Meaning                                                                             |
| ----------------------------------------------- | ----------------------------------------------------------------------------------- |
| `missing: <path>`                               | The pack has the file. The installed copy does not.                                 |
| `content differs: <path>`                       | The installed file has other bytes than the source file.                            |
| `mode differs: <path>`                          | The executable bits differ (`mode & 0o111`).                                        |
| `not in the skill manifest: <path>`             | The installed copy has a file that the pack does not have.                          |
| `manifest is missing or invalid`                | The manifest is missing, is not JSON, or has no `sources` object and `files` array. |
| `manifest source differs: <key> <old> -> <new>` | A version in `sources` differs from the installed package.                          |
| `manifest hash differs: <path>`                 | The manifest records another hash for a file, or does not list the file.            |
| `stale manifest entry: <path>`                  | The manifest lists a file that the pack does not have.                              |

The check ignores `installedAt`. When the manifest is missing or invalid, the
check does not report the other manifest lines.

`assertSkillPackInSync` throws an `Error` with this message:

```text
Installed skill files in .patchmill/skills do not match the skill pack:
- <line>
- <line>
Run npm ci and npm run skills:sync, then review git diff -- .patchmill/skills.
```

### Command-line script and npm scripts

`scripts/skill-pack.mjs` takes one argument, `sync` or `check`. It uses the
repository that contains the script as `rootDir`
(`dirname(dirname(fileURLToPath(import.meta.url)))`). Thus the current directory
does not matter.

`package.json` gets:

```json
"skills:sync": "node scripts/skill-pack.mjs sync",
"skills:check": "node scripts/skill-pack.mjs check"
```

Output and exit codes:

- `sync` prints `Skill pack is already in sync.` when it wrote and deleted
  nothing. Otherwise it prints
  `Skill pack synced: <written> written, <unchanged> unchanged, <removed> removed.`
  and `Review git diff -- .patchmill/skills.` It exits with 0.
- `check` prints `Skill pack is in sync.` and exits with 0, or prints the error
  message to stderr and exits with 1.
- Any other argument prints `Usage: node scripts/skill-pack.mjs sync|check` to
  stderr and exits with 1. An unexpected error prints its message to stderr and
  exits with 1.

### Superpowers upgrade reuses the check

`assertSynchronizedRepository` in `scripts/update-superpowers.mjs` keeps its
lockfile, notice and Superpowers target-version checks. It replaces its own hash
comparison, about 90 lines, with `await assertSkillPackInSync(rootDir)`. The
existing tests in `scripts/update-superpowers.test.mjs` keep their cases. The
new header line contains `files`, so the two `/manifest|files/i` expectations
would match any drift. They change to specific problem lines: the omitted
upstream file expects `/manifest hash differs/`. The manifest entry that the
design-resource test removes expects
`/manifest hash differs: codebase-design\/DEEPENING\.md/`. The loop in that
test, which damages or removes an installed design resource, gets the
expectation `/content differs|missing:/` in place of a bare `assert.rejects`.
The other expectations (`/hash|content/i` and
`not in the skill manifest: <path>`) stay.

The upgrade continues to refresh the pack with `patchmill skills update`. It
runs on a synchronized repository, and it tests that command end to end. This
change does not alter that.

### CI

`.github/workflows/ci.yml` gets the step `Check installed skill pack` with
`run: npm run skills:check`, directly after `Install dependencies` in the `node`
job. It does not go into `npm test`, because the Nix build runs `npm test`
without `.patchmill/`.

### Agent instructions

`AGENTS.md` gets this text in its Verification section, directly below the
skill-pack rule:

```markdown
- After you change `skills/` or a skill-pack dependency, run `npm ci` in this
  checkout, then `npm run skills:sync`, and commit the changes in
  `.patchmill/skills`. The sync reads upstream skills from `node_modules`, and a
  worktree without `node_modules` uses the parent checkout's copy.
  `npm run skills:check` fails when the installed copy differs from its sources.
  Do not call `installSkills` directly.
```

### Current drift

If `npm run skills:check` fails on the base branch after `npm ci`, the
implementation runs `npm run skills:sync` and commits the result with this
change. Then CI passes from the first commit that adds the step.

## Non-goals

- `patchmill skills update` keeps its refusal for edited files. Other projects
  need it to protect their edits.
- `installSkills` keeps its interface. It does not get path validation, because
  only the shared module and `patchmill init` and `skills update` call it, and
  they pass correct paths.
- No pre-commit hook. The check needs the installed npm packages and takes some
  time. CI is the gate.
- No change to how `patchmill init` installs the pack in other projects.

## Domain and architecture

This change adds development tooling for this repository. It does not change the
domain model or a product module. Domain modeling does not apply: no domain term
changes, and `GLOSSARY.md` has no skill-pack entry to update.

The design keeps one deep module for the pack contents. `installSkills` alone
decides what the pack contains. The new module adds sync and check behind a
small interface and hides the temporary install, the tree walk and the
comparison. The Superpowers upgrade script and the new command-line script both
use it. Thus the hash logic exists in one place, not two.

## Frontend design

Frontend design does not apply. The change has no browser-visible part.

## Testing

`scripts/skill-pack-lib.test.mjs` runs in `npm test`. It builds a fixture
repository in a temporary directory, with a copy of the installer and small fake
skill sources. `scripts/update-superpowers.test.mjs` already builds such a
fixture. The fixture code moves to a shared helper, so both tests use it. The
tests prove these behaviors through the module interface:

- After a sync, the check reports no problems. A second sync writes and deletes
  nothing and keeps `installedAt`.
- An edited, deleted or extra installed file gives `content differs`, `missing`
  or `not in the skill manifest`. A sync repairs each case and deletes the extra
  file and its empty directory.
- A changed source file in `skills/<name>` without a sync gives
  `content differs` and `manifest hash differs`. This is the #469 case.
- A changed manifest hash, a removed manifest entry and an invalid manifest give
  `manifest hash differs` and `manifest is missing or invalid`.
- A changed upstream package version gives `manifest source differs`.
- A changed executable bit gives `mode differs`.
- A relative `rootDir` works for both functions, and no file is written outside
  the fixture.
- The check does not change any file in the fixture.

The existing tests in `scripts/update-superpowers.test.mjs` prove that the
upgrade script still detects drift.

## Verification

- `npm test` and `npm run lint` pass.
- `npm run skills:check` passes on the branch.
- Manual drift test: edit one line in `skills/patchmill-label/SKILL.md`. Then
  `npm run skills:check` fails with `content differs` and
  `manifest hash differs`. `npm run skills:sync` repairs it. Then
  `git restore skills/patchmill-label/SKILL.md .patchmill/skills`, and
  `npm run skills:check` passes again. The sync rewrites `installedAt`, so the
  restore must include `.patchmill/skills`. Run this test after the drift repair
  is committed.

## Visual explanation

The sync writes the pack in place. The check writes an expected pack in a
temporary directory and compares it with the installed copy.

```mermaid
flowchart LR
    subgraph sources["Sources in this checkout"]
        S1["skills/&lt;name&gt;"]
        S2["node_modules: superpowers,<br/>simple-english, mattpocock-skills"]
    end
    I["installSkills<br/>(decides pack contents)"]
    sources --> I
    subgraph lib["scripts/skill-pack-lib.mjs"]
        SY["syncSkillPack"]
        CH["skillPackProblems"]
    end
    SY -- "repoRoot = rootDir" --> I
    CH -- "repoRoot = temporary dir" --> I
    I --> P[".patchmill/skills<br/>+ manifest"]
    I --> T["temporary expected pack"]
    SY -- "delete files not in manifest" --> P
    CH -- "compare files, modes,<br/>manifest sources and hashes" --> P
    CH -. compare .-> T
    N1["npm run skills:sync"] --> SY
    N2["npm run skills:check<br/>(CI step)"] --> CH
    U["update-superpowers.mjs<br/>assertSynchronizedRepository"] --> CH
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
