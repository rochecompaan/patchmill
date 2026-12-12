# Ignore the Nix result symlink

Issue: [#484](https://github.com/rochecompaan/patchmill/issues/484). Size: a
small change.

## Intent

`nix build` makes a `result` symlink in the directory where it runs. The
repository does not ignore `result`, so Git shows it as an untracked file. When
an agent runs `nix build` in an issue worktree, Patchmill cleanup then keeps the
worktree because "it has uncommitted changes". `AGENTS.md` tells agents to run
the Nix build when npm dependencies change, so this occurs again in each such
run.

## Current behavior

- Cleanup finds uncommitted changes with `git status --porcelain`
  (`src/kernel/merged-cleanup.ts:193`). This command does not show ignored
  files. Then it runs `git worktree remove` without `--force`. Ignored files do
  not block that command.
- Post-run verification uses the same command through
  `GitAdapter.hasUncommittedChanges` (`src/kernel/git.ts:169`, called from
  `src/kernel/run-once.ts:617`). A `result` symlink therefore also adds the
  warning "uncommitted changes in the worktree" (`src/kernel/verify.ts:184`). In
  planning chat approval, it stops the approval with the message to commit the
  planning documents (`src/kernel/chat-approval.ts:42`). The new rule removes
  this warning and this stop too.
- `.gitignore` ignores `.tmp/`, `node_modules/`, and `.superpowers/`. These did
  not block cleanup in the #471 run. It has no entry for `result` or `result-*`.
- Some repository tools need `./result`. CI (`.github/workflows/ci.yml`,
  `.github/workflows/mermaid-upgrade.yml`) and `scripts/update-mermaid.mjs` give
  `./result/bin/patchmill` to `scripts/smoke-serve.mjs`. The upgrade scripts
  (`scripts/update-mermaid.mjs`, `scripts/update-pi-deps.mjs`,
  `scripts/update-pi-subagents.mjs`, `scripts/update-superpowers.mjs`) give
  `nix build .#patchmill` as a verification step. The `patchmill:build` task in
  `devenv.nix` runs `nix build .#patchmill`.

## Goals

- A `result` symlink, or a `result-<output>` symlink, at the repository root
  does not make `git status --porcelain` show a change.
- Cleanup can remove a worktree after a `nix build` in it.

## Non-goals

- No change to cleanup code or to how it finds uncommitted changes.
- No change to the `AGENTS.md` verification rule or to the scripts.

## Anti-goals

- Do not hide real changes. Ignore only root-level `result` and `result-*`, not
  files or directories with these names deeper in the tree.
- Do not break tools that read `./result`.

## Approaches

1. **Ignore `/result` and `/result-*` in `.gitignore`. Chosen.** This works for
   each way that a person or agent runs `nix build`, and tools that read
   `./result` continue to work.
2. Change `AGENTS.md` to `nix build --no-link` or `nix build -o .tmp/result`.
   Rejected: it fixes only one rule. The scripts and the `devenv` task still
   make `./result`, and the CI smoke test needs that symlink.
3. Do both. Rejected: after approach 1, the `AGENTS.md` change adds no value.

The maintainer approved approach 1 in the planning chat.

## Design

Add this block to `.gitignore`, after the `# Devenv` block:

```gitignore
# Nix build output
/result
/result-*
```

The leading `/` anchors each pattern to the repository root. A pattern without a
trailing `/` matches a symlink, because Git records a symlink as a file.
`result-*` covers the symlinks that Nix makes for other outputs, for example
`result-dev`.

Issue worktrees use the tracked `.gitignore` of their branch. After the change
merges, new issue branches get the rule.

## Domain and architecture

Domain modeling and codebase design do not apply. The change is one ignore rule.
It adds no term, module, interface, or seam.

## Frontend design

Does not apply. There is no browser-visible change.

## Proof

There is no automated test. A test would only check a static configuration line
(Testing Value Gate). Verify by inspection:

1. Make test symlinks at the root: `ln -s /nix/store result` and
   `ln -s /nix/store result-dev`.
2. `git status --short` shows no `result` entries.
3. `git check-ignore -v result result-dev` names the new `.gitignore` rules.
4. `mkdir -p tmpcheck && touch tmpcheck/result` gives an untracked entry in
   `git status --short`. This shows that the anchor keeps nested files visible.
5. Remove the test symlinks and `tmpcheck/`.
6. `npm run lint` passes.

A real `nix build .#patchmill` is optional. The rule does not depend on how the
symlink is made.

## Visual explanation

The change moves `result` from the untracked set to the ignored set that cleanup
does not see:

```mermaid
flowchart LR
  B["nix build"] --> R["./result symlink"]
  R --> G{".gitignore has /result?"}
  G -- "no (today)" --> U["git status --porcelain: ?? result"]
  U --> K["Cleanup keeps worktree"]
  G -- "yes (proposed)" --> C["git status --porcelain: empty"]
  C --> D["Cleanup removes worktree"]
```

## Planning review

### Pass 1: combined spec and plan review

- **Scope:** this spec, combined with
  `docs/plans/2026-12-12-issue-484-ignore-the-nix-result-symlink-so-that-it-does-no-plan.md`.
- **Reviewer:** `reviewer`, model `claude-bridge/claude-opus-5-5`, thinking
  `high`, base `9403b30c26e3f45ac17a30986387d5c883a7e34f`.
- **Reviewed body SHA-256:** not recorded. The pass reviewed the uncommitted
  first draft, before the corrections below.
- **Survey:** cleanup runs `git status --porcelain` and then
  `git worktree remove` without `--force` (`src/kernel/merged-cleanup.ts`).
  `GitAdapter.hasUncommittedChanges` feeds post-run verification and chat
  approval. CI and the upgrade scripts use `./result`. In a throwaway repository
  the rules ignored root `result` and `result-dev`, kept `tmpcheck/result`
  visible, and `git worktree remove` succeeded with the ignored symlinks
  present.
- **Findings:**
  - S1 (suggestion): "Current behavior" gave `git.ts:169` as a cleanup caller;
    it serves post-run verification and chat approval. **Accepted:** Current
    behavior now names both consumers and the extra warning and stop that the
    rule removes.
  - S2 (suggestion): `scripts/smoke-serve.mjs` does not run
    `./result/bin/patchmill` itself; callers pass it in. **Accepted:** Current
    behavior names CI and `scripts/update-mermaid.mjs` as the callers.
  - No blockers.
- **Inspection limits:** no real `nix build` (stand-in symlinks). Only Prettier
  and markdownlint ran on the drafts. `git worktree remove` checked with Git
  2.56.0 only.
- **Confirmation:** not required. There were no blockers, and the accepted
  suggestions change only the description of current behavior.
- **Final body SHA-256:**
  `56f4529e59995284967db44d08b986064c85cd9cd83666619a68474e3d6f9657`
- **Outcome:** `ready`
