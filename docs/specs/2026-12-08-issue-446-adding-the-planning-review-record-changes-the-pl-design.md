# Keep the planning body hash stable when the Planning review record is added

Issue: [#446](https://github.com/rochecompaan/patchmill/issues/446)

## Intent

The Planning review record stores the SHA-256 of the document body. The body is
the document text before the `## Planning review` heading. The planning skill
says that receipt-only edits do not change the hash. In practice, adding the
record changes the hash although the document text does not change.

This change makes the hash the same for a document without a record and the same
document with a record. Then the planner can compute the hash once, before it
adds the record, and the hash stays correct.

## Current behavior

`planningBody` in `skills/patchmill-planning/scripts/body-hash.mjs` returns:

- the whole text when the document has no record; or
- every line before the record heading, each with a line feed, when the document
  has a record.

markdownlint (MD022) and Prettier require a blank line before the
`## Planning review` heading. That blank line is part of the body when there is
a record. It is not part of the body when there is no record, because the
document then ends with one line feed after its last line. So the two bodies are
different:

| Document                                    | Body today                  |
| ------------------------------------------- | --------------------------- |
| `# T\n\ntext\n`                             | `# T\n\ntext\n`             |
| `# T\n\ntext\n\n## Planning review\n\nok\n` | `# T\n\ntext\n\n` (differs) |

The issue and its comments give evidence from issues #382, #250, #438 and #378.
In each run, the planner had to compute the hashes a second time or explain the
difference in the record.

## Decision

`planningBody` returns a normalized body. The same rule applies with and without
a record:

1. Take the lines before the record heading, or all lines when there is no
   record.
2. Remove the blank lines at the end. A blank line contains only spaces and
   tabs, and can end with a carriage return (CRLF).
3. Remove the carriage return at the end of the last remaining line, if there is
   one.
4. Join the remaining lines and end each line with a line feed.

When no line remains, the body is the empty string.

Lines before the last non-blank line keep their raw bytes, including CRLF line
endings and trailing spaces. Only the end of the body changes.

```text
planningBody(text)
  lines = text split at "\n"
  find record heading (outside fenced code); fail on duplicate or not last
  body = lines before record, or all lines
  drop trailing lines that match /^[ \t]*\r?$/
  drop "\r" at the end of the last line
  return each line + "\n", joined
```

Results:

| Document                                        | Body after the change |
| ----------------------------------------------- | --------------------- |
| `# T\n\ntext\n`                                 | `# T\n\ntext\n`       |
| `# T\n\ntext\n\n## Planning review\n\nok\n`     | `# T\n\ntext\n`       |
| `# T\n\ntext` (no final line feed)              | `# T\n\ntext\n`       |
| `# T\n\ntext\n\n\n`                             | `# T\n\ntext\n`       |
| `# T\r\n\r\ntext\r\n`                           | `# T\r\n\r\ntext\n`   |
| `# T\r\n\r\ntext\r\n\r\n## Planning review\r\n` | `# T\r\n\r\ntext\n`   |

### Why this rule

- **One rule for both cases.** The issue and the triage comment ask for the same
  rule with and without a record. The rule does not depend on how many blank
  lines come before the heading, or on a final line feed.
- **CRLF gives the same result.** Step 3 makes a CRLF document without a record
  hash the same as the same document with a record. Without step 3, the last
  line would end with `\r\n` in one case and `\n` in the other.
- **Most earlier hashes stay valid.** Prettier writes LF documents with one
  final line feed. For such a document without a record, the new body is
  byte-for-byte the old body. So a hash that a planner computed before it added
  the record is the same under the new rule.

### Consequence for existing records

Some records in merged documents store a final body hash that the planner
computed after it added the record. Under the new rule, those hashes no longer
match. There is no migration:

- The kernel does not read body hashes. Only planners compare them, for the
  documents of the issue in progress.
- Merged records are history. A planner checks a record only for a document that
  crosses a review boundary in its own session.
- An issue that is in planning when this change merges can see one stale record.
  Then the boundary check runs a new Planning review, as it does after any edit.

### Skill text

The skill text in `skills/patchmill-planning/SKILL.md` says: "Receipt-only edits
do not change the hash." After this change, that sentence is true. Add one
sentence before it that names the cause, so that planners do not compute the
hash twice:

> The helper ignores blank lines at the end of the body, so adding the record
> does not change the hash.

The site guide `site/src/content/docs/guides/skills-configuration.md` does not
describe how the hash is computed. It stays unchanged. The `patchmill-plan`
skill only names the helper, and `planning-review.md` does not mention it. They
stay unchanged.

### Project-local copy

`.patchmill/skills/patchmill-planning/` is a managed copy of
`skills/patchmill-planning/`. Its manifest
`.patchmill/skills/patchmill-skill-pack.json` stores the SHA-256 of each file.
Refresh the copy and the manifest with `node bin/patchmill.ts skills update`,
not by hand. Today both copies of `body-hash.mjs` are identical.

## Non-goals

- No change to the fence rules, to the duplicate-record check, or to the rule
  that the record must be the last section.
- No change to the hash algorithm or the output format of the command.
- No rewrite of hashes in merged records.
- No normalization of line endings or trailing spaces inside the body.

## Domain and architecture

This change does not define or change architecture. It fixes the output of one
existing helper function and does not add a module, an interface, a seam, or a
domain term. Domain modeling and codebase design do not apply.

## Frontend design

Frontend design does not apply. The change is a command-line helper and skill
text. It has no browser-visible part.

## Testing

Add regression tests to `scripts/planning-body-hash.test.mjs`, which imports the
helper from `skills/patchmill-planning/scripts/body-hash.mjs`:

- A document without a record and the same document with a record (one blank
  line before the heading) have the same hash. This is the regression from the
  issue.
- More than one blank line, whitespace-only lines, or no final line feed give
  the same hash.
- The same pair with CRLF line endings has the same hash.
- A body edit still changes the hash (the existing test covers this).
- A document of only blank lines gives the empty body.

Update the two existing assertions that expect the old output:

- "hashes the whole text when no record exists": the body of
  `"# Plan\n\nTask A\n"` stays equal to the text. Add a case where the text ends
  with blank lines.
- "handles CRLF and mixed line endings": `planningBody(a)` becomes
  `"# Plan\r\nbody\n"`.

## Verification

- `node --test scripts/planning-body-hash.test.mjs`
- `npm test` and `npm run lint`
- `git diff` after `skills update` shows the same `body-hash.mjs` and `SKILL.md`
  changes under `.patchmill/skills/`, and the new hashes in the manifest.

## Visual explanation

How the body is cut from a document, today and after the change:

```diff
 planningBody(text)
   lines = text split at "\n"
   find record heading; fail on duplicate or not last
-  if no record: return text
-  return lines before record, each + "\n"
+  body = lines before record, or all lines
+  drop trailing blank lines (spaces, tabs, optional "\r")
+  drop "\r" at the end of the last line
+  return each line + "\n", joined
```

```mermaid
flowchart LR
  A["Document without record<br/># T, blank, text, EOF"] --> N[planningBody]
  B["Same document with record<br/># T, blank, text, blank, ## Planning review"] --> N
  N --> C["# T, blank, text + LF"]
  C --> H[Same SHA-256]
```

## Planning review

### Review 1 (combined: spec and plan)

- Scope: the spec and the plan together (no gate; the boundary is the start of
  implementation).
- Reviewer: `reviewer` agent, model `claude-bridge/claude-opus-5-5`, thinking
  `high`. Base revision: `61a7100`.
- Reviewed body SHA-256: spec
  `9d5ba636118a91188a8412083400071277e23f5d4d9408dfe293fbdbc5458e1f`; plan
  `53cbc6aaa0869260f1e1574dd4ac07da573dc8bd9bd8d0a5a912c8974c69ca35`. The plan
  was compared with the spec at that hash.
- Survey: `planningBody` and `bodyHash` in
  `skills/patchmill-planning/scripts/body-hash.mjs` are pure functions. Nothing
  in `src/`, `bin/`, `test-support/` or `web/` reads body hashes. The site guide
  does not describe how the body is cut. All manifest hashes match the managed
  copy. The reviewer ran the plan's tests against a scratch implementation: all
  13 pass, and exactly the 5 new or updated tests fail on the base helper. All 6
  rows of the spec's Results table reproduce.
- Findings and dispositions:
  - No blockers.
  - S1 (plan): the LF regression test used two blank lines before the heading,
    not the single MD022 blank line from the issue. Accepted: `withRecord` now
    has one blank line.
  - S2 (plan): the skill-text edit must be reflowed before `skills update`
    copies it. Accepted: Task 2 Step 1 runs `prettier --check` first.
  - S3 (spec): `planning-review.md` does not mention the helper. Accepted:
    reworded the "Skill text" section.
- Confirmation: not required, because there were no blockers.
- Limits: the reviewer did not run `npm ci`, `skills update`, `npm test` or
  `npm run lint` in the worktree.
- Final body SHA-256: spec
  `7a4af57d288a37f17d5845bc6be102f55e94d82a75abb14395e458934f8ab647`; plan
  `1d861d74ae09c07e690f899562e5e7189ee24c9863b861e9311553322d947a2f`. The plan
  was compared with the spec at that hash. These hashes use the rule that this
  change introduces. The helper at base `61a7100` still includes the blank line
  before this record and gives spec
  `5c2af6c13a2c38842f4016f81f9d526d696cf1abd2c86e06bddf6eeaf44921f6` and plan
  `3c91b5681096689b7289fa03fe8d383398ac80f444cf8fccc8e2fc4688c67c76`.
- Outcome: `ready`.
