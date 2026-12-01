---
name: patchmill-release-notes
description:
  'Use when preparing a Patchmill release, or when asked to write, rewrite, or
  review the release notes or the description of the release-please release PR
  ("chore(main): release X.Y.Z").'
---

# Patchmill release notes

Patchmill publishes a release when the release-please PR merges. The GitHub
release notes come from the **body of that PR**, not from `CHANGELOG.md`. So you
write the release notes by editing the PR description. Release-please's
generated list of commits stays in `CHANGELOG.md`.

The task is to replace the generated commit list in the PR body with a short
narrative for users, in the style of earlier releases.

## Timing rule: edit, then release, then merge other work

Every push to `main` reruns `.github/workflows/release-please.yml`, and
release-please rewrites the release PR body. A merge after your edit wipes out
the edited notes.

- Edit the body only when no other merge to `main` is planned before the
  release.
- Don't merge, push, or commit anything to `main` while the edited body waits
  for review. That includes this skill and any other doc or chore change. Keep
  such work on a branch until the release PR has merged.
- Before the release PR merges, check that the body is still your version:
  `gh pr view <N> --json body -q .body | head -20`. If release-please overwrote
  it, apply your saved file again.
- Keep a copy of the original and the new body in `/tmp` so that you can restore
  or reapply either one.

## Gather the facts

1. Find the release PR and the previous release:

   ```sh
   gh pr list --state open --search "chore(main): release" --json number,title
   gh release list --limit 3
   ```

2. Read the notes of the last two releases. They set the style that you copy:

   ```sh
   gh release view vX.Y.Z --json body -q .body
   ```

3. Read the generated body, and list the commits since the last tag:

   ```sh
   gh pr view <N> --json body -q .body > /tmp/release-body-original.md
   git fetch -q && git log --format='=== %h %s%n%b' vPREV..origin/main
   ```

4. Commit bodies are often empty. Read the **merged PR descriptions** for each
   `feat`, `fix`, `docs`, and `chore(deps)` commit. The useful parts are the
   Summary, "Human Reviewer Callouts" (behavior changes, new config keys, new
   permissions), and "Known limits":

   ```sh
   for n in <pr numbers>; do echo "#### $n"; gh pr view $n --json title,body -q '.title, .body'; done > /tmp/release-prs.txt
   ```

5. For a fix, read the issue that it closes, so that you can say what was wrong
   before. Don't guess the "before" behavior.
6. Check exact config names, defaults, and upgrade advice in the user docs on
   `origin/main`: `README.md` and
   `site/src/content/docs/getting-started/configuration.md`.

## Structure

Copy this layout. The v1.2.0 and v1.3.0 notes are the reference examples.

```text
:robot: I have created a release *beep* *boop*
---


## [X.Y.Z](https://github.com/rochecompaan/patchmill/compare/vPREV...vX.Y.Z) (YYYY-MM-DD)

<Intro: 3 to 5 short paragraphs, no headings.>

### <Headline feature>

<One sentence that says what it does.> (#PR)

- **Bold lead-in sentence.** Detail sentences. (#PR)

### <Second feature> ...

### <Smaller changes grouped by area, e.g. "Console, review, and hosts">

### Upgrade notes

- **Bold lead-in.** What changed and what the user must do. (#PR)
- Configuration and saved state from X.Y work as they are. All new settings are optional.

### Dependencies

- Pi runtime packages are now A.B.C. (#PR)

---
This PR was generated with [Release Please](https://github.com/googleapis/release-please). See [documentation](https://github.com/googleapis/release-please#release-please).
```

- Keep the release-please header, the `## [X.Y.Z](compare link) (date)` line,
  and the footer exactly as release-please wrote them.
- **Intro.** The first paragraph starts with "Patchmill X.Y …" and describes the
  main change from the user's side: what was wrong or missing before and what
  happens now. The next paragraphs cover the other big features. A short
  paragraph then sums up the smaller fixes. When there are upgrade notes, the
  last paragraph says "Read the upgrade notes at the end." and names the most
  important one.
- **Choose the lead by effect, not size.** Lead with the change that most
  changes what Patchmill is or how operators use it, not the largest diff or the
  most PRs. In 1.3.0 the Retro leads, because it makes Patchmill a factory that
  improves itself, though the Stall work touched more code. When two features
  compete, ask the user which one leads.
- **Feature sections.** Give each big feature a `###` section. Start with one
  sentence that says what it does, then add bullets with a bold lead-in
  sentence. Add a closing paragraph only for a doc page, a related command, or a
  default.
- **Smaller changes.** Put fixes and small features in one or two sections
  grouped by area. Each bullet says what was wrong before and what happens now.
- **Upgrade notes.** List here every breaking change, changed default, new
  required tool, new failure mode, new permission, and every file that Patchmill
  now owns. The "Human Reviewer Callouts" of each PR are the source. Tell the
  user what to do, for example "run `patchmill skills update`" when the skill
  pack gained skills. End with the line about config and saved state.
- **Dependencies.** Only Pi runtime packages and pi-subagents, with versions.
- **References.** Use the merged PR number, for example `(#427)`, not the issue
  number. Put it at the end of the bullet, or at the end of the first sentence
  of a section that one PR owns.

## What to leave out

- `ci`, test, refactor, and internal-only commits, such as upgrade workflow
  repairs. Mention them only when users notice the change.
- Commit hashes, internal TypeScript names, rulings, review findings, deferred
  findings, validation output, and run-cost tables from PR descriptions.
- Internal module APIs. Describe CLI flags, config keys, log lines, comments,
  labels, files, and pages that users see.

## Writing style

- Write for an operator who runs Patchmill, not for a maintainer of the code.
- Short sentences, active voice, simple present tense. Contractions are fine.
- Use the project's terms from `GLOSSARY.md` (Issue run, Run attempt, Needs
  Info, Stall, Retro, Session cap) and capitalize them as the glossary does.
- Put exact names in backticks: config keys with defaults (`pi.maxStalls`,
  default 3), commands, labels, paths, and log lines.
- Bold only the lead-in sentence of a bullet and UI labels such as **Start**.
- Say what changed for the user, then why when that helps. Don't use marketing
  words.
- Every claim must come from a PR description, an issue, the docs, or the code.
  If you can't confirm a detail, leave it out.

## Apply and check

1. Write the new body to `/tmp/release-body.md`.
2. Run `npx prettier --check --prose-wrap preserve /tmp/release-body.md` if you
   want, but don't reflow paragraphs. Earlier release bodies keep each paragraph
   and each bullet on one line.
3. Apply it and compare:

   ```sh
   gh pr edit <N> --body-file /tmp/release-body.md
   gh pr view <N> --json body -q .body | diff - /tmp/release-body.md
   ```

   A missing trailing newline is the only expected difference.

4. Tell the user that the body is ready for review. Remind them that any merge
   to `main` before the release PR merges overwrites the body.
