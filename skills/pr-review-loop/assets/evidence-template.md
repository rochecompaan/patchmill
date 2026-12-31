# Evidence template

Only the text from `<!-- pr-review-loop:start -->` to
`<!-- pr-review-loop:end -->` goes into the PR body. Full reviewer reports never
go in the body: each one is a PR comment, linked from the rounds table. Fill in
every `{{...}}` placeholder. Repeat a line or table row once for each item.

The part above the review log is the handover, which a human reviewer reads.
Keep it short: a few plain sentences at most per item, and no part that has
nothing in it. Use a file path only where the reader must open that file.
Everything else goes in the collapsed review log. Write every item as "Writing
for people" in `SKILL.md` describes.

Values:

- `{{HEAD_NOTE}}`: `the PR head when this was written`, or
  `the PR head was <sha> when this was written` when they differ.
- `{{REVIEW_NOTE}}`: `A fresh reviewer saw this commit.`,
  `A fresh reviewer saw <last reviewed sha>, and a fix check read the later fixes.`,
  `A fresh reviewer or a fix check last saw <last checked sha>. Nobody reviewed the later fixes again.`,
  or `No fresh reviewer completed a review of this commit.` when the final round
  has no usable fresh review.
- `{{OUTCOME}}`: `Clean`, `Cap reached`, `In progress`, or
  `Incomplete: <reason>`. `In progress` means the run wrote this after a round
  and has not finished. While the Open table has rows, end the Result line with
  `Open decisions: <IDs>.` for every outcome.
- `{{DECISION}}`: one open decision, in the item format of `SKILL.md`
  section 10.
- `{{TRY}}`: one thing to open, run, or click, and what the reader then sees.
  Put screenshots here.
- `{{DESIGN_STATE}}`: the baseline and its approval. Use
  `Nobody has approved this system design yet. Read the [system design page](<link>).`
  when the system design approval is `none`, and link the spec or the issue when
  there is no page. Otherwise use
  `Compared with the approved [system design page](<link>).`, or the same
  sentence for the spec.
- `{{DIFFERENCE}}`: one difference from the system design: what the system
  design says, what was built, and why.
- `{{CALLOUT}}`: one reviewer callout that still applies, such as a migration or
  a permission change.
- `{{LEFT_OUT}}`: one item that the requirements exclude or postpone: what is
  not there, and what says so.
- `{{KNOWN_LIMIT}}`: one line for each known limit, as
  `<ID> known limit: <limit>.`, where `<ID>` is the earlier finding whose fix
  was reverted.
- `{{SET_ASIDE}}`: the number of Declined and Deferred rows.
- `{{ROUNDS_WORD}}`: `round` or `rounds`.
- `{{UNREVIEWED}}`: the fixes that no fresh reviewer saw, and why, such as
  `Nobody reviewed the last 2 fixes again (R5-1 and R5-3), because the time limit came first.`
  Leave it out when there are none.
- `{{FIX_CHECK}}`: `<n> findings on <first sha>..<last sha> (<model>)`,
  `not needed: <reason>`, or `not completed: <reason>`. Give each fix check of
  the run its own line.
- `{{FINDING}}`: what goes wrong, when, and for whom, in full sentences a reader
  can follow without the report.
- `{{REASON}}`: what was decided, then why, such as
  `Not changed. This only happens if ...`.
- `{{FIX}}`: what changed and why, then the fix commit, then the test that
  failed before and passes after, or the direct check used instead. Mark a fix
  that no fresh reviewer and no fix check saw with
  `not reviewed by a fresh reviewer`. Add `reverted by <sha> (<reason>)`,
  `reverted by <sha> (known limit: <limit>)`, `restored by <sha>`, or
  `later replaced by <ID>` when they apply.
- `{{RECOMMENDATION}}`: what the loop recommends, and why, in one sentence.
- `{{FINDING_COUNT}}`: the number of findings. Name repeats of earlier items,
  such as `4 (repeats R1-3)`.
- `{{SEVERITY}}`: `Critical`, `Important`, `Minor`, or `Not graded` for a
  "Declined to judge" item that was set aside.
- `{{FOLLOW_UP}}`: why the work was deferred, then an issue reference such as
  `#831`, or `not filed`.
- `{{REPORT_LINK}}`: `[report](<comment URL>)` for the round's report comment,
  `-` when the round has no usable report, or `removed for size` for a report an
  earlier version of the skill removed.
- When only one model family was available, end the Result line with
  `Only one model family was available.`

Leave out each handover part, line, and log table that is empty, with its
heading. Never write a table row or line of `(none)`.

Evidence from an earlier version of the skill has other visible parts, such as
"For you to check". Write the whole section again in the form below.

<!-- markdownlint-disable MD036 -->

<!-- pr-review-loop:start -->

## Review evidence

**Result:** Run {{RUN}}: {{OUTCOME}} after {{RUN_ROUNDS}} {{ROUNDS_WORD}}.
{{TOTAL}} findings across all runs: {{FIXED}} fixed, {{DECLINED}} declined,
{{DEFERRED}} deferred, {{OPEN}} open.

**Evidence head** `{{EVIDENCE_HEAD}}`, {{HEAD_NOTE}}. {{REVIEW_NOTE}} Later
pushes are not reviewed.

**Decisions for you**

{{DECISION}}

**Try this**

- {{TRY}}

**System design**

{{DESIGN_STATE}}

- {{DIFFERENCE}}
- {{CALLOUT}}

**Left out**

- {{LEFT_OUT}}
- {{KNOWN_LIMIT}}

**Handled without you**

{{FIXED}} findings fixed and {{SET_ASIDE}} set aside. The review log below has
each one, and you can reopen any of them. {{UNREVIEWED}}

<details><summary>Review log: rounds, all findings, validation</summary>

### Rounds

| Run     | Round     | Trigger     | Model     | Commit reviewed    | Findings          | Verdict     | Report          |
| ------- | --------- | ----------- | --------- | ------------------ | ----------------- | ----------- | --------------- |
| {{RUN}} | {{ROUND}} | {{TRIGGER}} | {{MODEL}} | `{{REVIEWED_SHA}}` | {{FINDING_COUNT}} | {{VERDICT}} | {{REPORT_LINK}} |

Fix check: {{FIX_CHECK}}

### Open

| ID     | Severity     | Finding     | Recommendation     |
| ------ | ------------ | ----------- | ------------------ |
| {{ID}} | {{SEVERITY}} | {{FINDING}} | {{RECOMMENDATION}} |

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
