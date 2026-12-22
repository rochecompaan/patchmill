# Evidence template

Only the text from `<!-- pr-review-loop:start -->` to
`<!-- pr-review-loop:end -->` goes into the PR body. Full reviewer reports never
go in the body: each one is a PR comment, linked from the rounds table. Fill in
every `{{...}}` placeholder. Repeat a line or table row once for each item.

The part above the review log is what a human reviewer reads. Keep it short: a
few plain sentences at most per item, no file paths, and no section that has
nothing in it. Everything else goes in the collapsed review log. Write every
item as "Writing for people" in `SKILL.md` describes.

Values:

- `{{HEAD_NOTE}}`: `the PR head when this was written`, or
  `the PR head was <sha> when this was written` when they differ.
- `{{REVIEW_NOTE}}`: `A fresh reviewer saw this commit.`,
  `A fresh reviewer last saw <last reviewed sha>; later fixes are listed below.`
  when the final round made fixes, or
  `No fresh reviewer completed a review of this commit.` when the final round
  has no usable fresh review.
- `{{OUTCOME}}`: `Clean`, `Cap reached`, `In progress`, or
  `Incomplete: <reason>`. `In progress` means the run wrote this after a round
  and has not finished; add the findings that wait for a ruling. While any Agent
  ruling is in the evidence, end the Result line with
  `Awaiting a ruling: <IDs>.` for every outcome.
- `{{AGENT_RULING}}`: one line for each open Agent ruling, as
  `<ID> agent ruling: <ruling>. <reason>. Cost if wrong: <cost>.`
- `{{KNOWN_LIMIT}}`: one line for each known limit, as
  `<ID> known limit: <limit>.`, where `<ID>` is the earlier finding whose fix
  was reverted.
- `{{ROUNDS_WORD}}`: `round` or `rounds`.
- `{{UNREVIEWED}}`: a check item for fixes made in the final round of the latest
  run, such as
  `3 Minor fixes made after the last review were not reviewed again (R4-1 to R4-3).`
  Leave it out when there are none.
- `{{FINDING}}`: what goes wrong, when, and for whom, in full sentences a reader
  can follow without the report.
- `{{REASON}}`: what was decided, then why, such as
  `Not changed. This only happens if ...`.
- `{{IMPORTANT_HEADING}}`: `Important fixes`, or `Critical and Important fixes`
  when any fixed finding is Critical. Start a Critical row's finding with
  `**Critical:**`.
- `{{FIX_SHORT}}`: a brief description of what changed, then the fix commit. Add
  `not reviewed again`, `reverted by <sha> (<reason>)`,
  `reverted by <sha> (known limit: <limit>)`, `restored by <sha>`, or
  `later replaced by <ID>` when they apply.
- `{{FIX}}`: what changed and why, then the fix commit, then the test that
  failed before and passes after, or the direct check used instead. Mark fixes
  made in the final round of a run with `not reviewed by a fresh reviewer`. Add
  the same `reverted by`, `restored by`, and `later replaced by` forms as
  `{{FIX_SHORT}}` when they apply.
- `{{REASON}}`, `{{FOLLOW_UP}}`, and `{{FIX}}`: for an Agent ruling, the cell
  starts with the exact text `Agent ruling, awaiting the author:`. Use one of
  these forms:
  - Declined:
    `Agent ruling, awaiting the author: <reason>. Cost if wrong: <cost>.`
  - Fixed:
    `Agent ruling, awaiting the author: <reason>. Cost if wrong: <cost>. Fix: <what changed>, <fix commit>, <test or direct check>.`
  - Deferred:
    `Agent ruling, awaiting the author: <reason>. Cost if wrong: <cost>. Follow-up: not filed.`

  When the author confirms the ruling, remove only the prefix. The rest of the
  cell, such as `Follow-up: not filed`, stays.

- `{{FINDING_COUNT}}`: the number of findings. Name repeats of earlier items,
  such as `4 (repeats R1-3)`.
- `{{SEVERITY}}`: `Critical`, `Important`, `Minor`, or `Not graded` for a
  "Declined to judge" item the author set aside.
- `{{FOLLOW_UP}}`: why the work was deferred, then an issue reference such as
  `#831`, or `not filed`.
- `{{REPORT_LINK}}`: `[report](<comment URL>)` for the round's report comment,
  `-` when the round has no usable report, or `removed for size` for a report an
  earlier version of the skill removed.
- When only one model family was available, end the Result line with
  `Only one model family was available.`

Leave out these parts when they are empty: "For you to check", its
`{{AGENT_RULING}}`, `{{KNOWN_LIMIT}}`, and `{{UNREVIEWED}}` lines, the Critical
and Important fixes table, the Minor fixes line, "Declined", "Deferred", and the
Fixed, Declined, and Deferred tables in the log. Leave out the heading with the
part. Never write a table row or line of `(none)`.

<!-- markdownlint-disable MD036 -->

<!-- pr-review-loop:start -->

## Review evidence

**Result:** Run {{RUN}}: {{OUTCOME}} after {{RUN_ROUNDS}} {{ROUNDS_WORD}}.
{{TOTAL}} findings across all runs: {{FIXED}} fixed, {{DECLINED}} declined,
{{DEFERRED}} deferred.

**Evidence head** `{{EVIDENCE_HEAD}}`, {{HEAD_NOTE}}. {{REVIEW_NOTE}} Later
pushes are not reviewed.

**For you to check**

- {{CALLOUT}}
- {{AGENT_RULING}}
- {{KNOWN_LIMIT}}
- {{UNREVIEWED}}

**{{IMPORTANT_HEADING}}**

| ID     | Finding     | Fix           |
| ------ | ----------- | ------------- |
| {{ID}} | {{FINDING}} | {{FIX_SHORT}} |

{{MINOR_FIXED}} Minor fixes are in the review log.

**Declined**

- {{ID}}: {{FINDING}} {{REASON}}

**Deferred**

- {{ID}}: {{FINDING}} {{FOLLOW_UP}}

<details><summary>Review log: rounds, all findings, validation</summary>

### Rounds

| Run     | Round     | Trigger     | Model     | Commit reviewed    | Findings          | Verdict     | Report          |
| ------- | --------- | ----------- | --------- | ------------------ | ----------------- | ----------- | --------------- |
| {{RUN}} | {{ROUND}} | {{TRIGGER}} | {{MODEL}} | `{{REVIEWED_SHA}}` | {{FINDING_COUNT}} | {{VERDICT}} | {{REPORT_LINK}} |

### Fixed

| ID     | Severity     | Finding                       | Fix     |
| ------ | ------------ | ----------------------------- | ------- |
| {{ID}} | {{SEVERITY}} | {{FINDING}} (`{{FILE_LINE}}`) | {{FIX}} |

### Declined

| ID     | Severity     | Finding     | Reason     |
| ------ | ------------ | ----------- | ---------- |
| {{ID}} | {{SEVERITY}} | {{FINDING}} | {{REASON}} |

### Deferred

| ID     | Severity     | Finding     | Follow-up     |
| ------ | ------------ | ----------- | ------------- |
| {{ID}} | {{SEVERITY}} | {{FINDING}} | {{FOLLOW_UP}} |

### Validation on `{{EVIDENCE_HEAD}}`

- `{{COMMAND}}`: {{COMMAND_RESULT}}

</details>
<!-- pr-review-loop:end -->
