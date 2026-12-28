# Design review for specs and plans

## Design review

### Decisions

| Decision                    | Chosen                                             | Rejected, and why                                                                                       |
| --------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Where the review lives      | A section at the top of the spec and the plan      | A separate file or JSON: it can drift from the document, and GitHub would not show it with the document |
| What happens to old visuals | Replace the spec explainer and Visual explanation  | Keep them as extras: the reader gets three overlapping views again                                      |
| Who gets a review           | Every new or materially revised spec and plan      | Keep the label and the question: a developer cannot rely on a view that is sometimes absent             |
| Who catches a wrong review  | The Planning reviewer checks it against the source | Trust the planner: a developer who approves from the review would not see the mistake                   |
| How signatures are shown    | A `diff` block for each file                       | A class diagram: long signatures do not fit in boxes, and its `+` and `-` marks mean public and private |

### System design

```mermaid
flowchart LR
  P["Planning skill (changed)<br/>writes the Design review"] --> D["Spec or plan<br/>Design review section (new)"]
  R["Planning reviewer (changed)<br/>checks the review"] --> D
  D --> S["Web server (changed)<br/>finds the section"]
  S --> V["Document viewer (changed)<br/>opens on the review"]
  X["Spec explainer (removed)<br/>skill, label, question"]
```

### Domain model

| Term                   | Change  | Meaning                                                                        |
| ---------------------- | ------- | ------------------------------------------------------------------------------ |
| Design review          | new     | The section at the top of a spec or plan that a developer can approve from     |
| Spec explainer         | removed | Replaced by the Design review. Old pages still open                            |
| Planning visualization | removed | Replaced by the diagram in the Design review. Old pages still open             |
| Issue document         | changed | Still includes old explainer and show-me pages, but Planning makes no new ones |

### Business rules

| Rule                                  | Today                                         | After this change                                     |
| ------------------------------------- | --------------------------------------------- | ----------------------------------------------------- |
| When a spec gets a review view        | Only with a label, or a Yes to a question     | Always                                                |
| When a plan gets a review view        | Never                                         | Always                                                |
| What opens from the Spec or Plan chip | The full document                             | The Design review, with a switch to the full document |
| A document without a Design review    | Opens in full                                 | Opens in full, with no switch                         |
| A wrong or incomplete review          | A finding against the page, which is optional | A blocker in the Planning review                      |
| `labels.specExplainer` in a config    | Sets the label name                           | Accepted and ignored                                  |

## Intent

Developers judge a spec or plan from the Patchmill web page, often without an
IDE. They read summaries, file lists, and signatures. They do not read method
bodies or thousands of words of prose. Planning must give them enough to judge
the design, and no more.

## Goals

- A developer can approve a spec or a plan from its Design review alone.
- The review shows only what changes, with the least unchanged context that
  places it.
- A small fix fits on one screen.
- The full document is one click away.

## Non-goals

- Comparing the planned files and signatures with the finished pull request.
- Changing gates, approval controls, or the chat.
- Adding Design reviews to approved documents that a session does not change.
- A script that validates the review. The Planning reviewer does this check.

## Anti-goals

- A second document that a developer must read as well as the first.
- Method bodies, simulators, timelines, or quizzes.

## Approaches

1. **A section in the document (chosen).** One source, one commit, and one
   Planning review record. It also shows on GitHub. The web server must find the
   section in the Markdown.
2. **A separate Markdown file.** Simple to serve, but it can drift from its
   document and needs its own record.
3. **Structured data that the web page draws.** It allows richer views, but it
   needs a schema and a validator, and it is unreadable on GitHub.

## Design

### The section

`## Design review` is the first section after the title. Its parts are
level-three headings, always present, in this order:

| Document | Part                   | Content                                                                                   |
| -------- | ---------------------- | ----------------------------------------------------------------------------------------- |
| Spec     | Decisions              | Table: decision, chosen, rejected and why. At most five                                   |
| Spec     | System design          | One Mermaid flowchart, at most 12 boxes, with each box marked in words                    |
| Spec     | Domain model           | Table: term, change, meaning. A flowchart only if relationships change                    |
| Spec     | Business rules         | Table: rule, today, after this change. Includes failures that a user would notice         |
| Plan     | Files                  | Table: change, file, why. Every product file. Tests are grouped with a count              |
| Plan     | Classes and methods    | One `diff` block for each file: added, changed, and removed signatures. No bodies         |
| Plan     | Changes since the spec | What the plan adds to or settles beyond the spec, and approved departures. Usually "None" |

- A plan puts its usual header (Goal, Architecture, and so on) under
  `## Overview`, so that the header stays out of the review.
- A part with nothing to report has one line, for example `No change.`
- Marks are words: new, changed, removed. Colour never carries meaning alone.
- The tables and prose of one review stay under about 400 words.
- The review summarises its document. It never holds a fact that the rest of the
  document does not support.

A plan still cannot contradict an approved spec on its own authority. A conflict
goes to the maintainer first, as it does today. The plan then lists the approved
departure under Changes since the spec.

### In the web viewer

The Spec and Plan chips open the same dialog as today:

```text
Plan
Record Pi usage in the Event ledger
docs/plans/…-plan.md   at 1a2b3c4   On branch agent/issue-234-…
[Design review] [Full plan]   View on GitHub
─────────────────────────────────────────────────────────────
Files
  new      src/usage/recorder.ts     Records finished sources
  changed  src/kernel/run-once.ts    Calls the recorder
Classes and methods
  src/usage/recorder.ts
  + createUsageRecorder(deps: RecorderDeps): UsageRecorder
Changes since the spec
  None.
```

- The dialog opens on the Design review. The full view shows the whole document,
  including the review, so nothing can be lost by the split.
- Added and removed lines in a `diff` block are coloured and keep their `+` and
  `-` marks.
- The section starts at the first level-two heading with the text "Design
  review", in any letter case. It ends at the next heading of level one or two.
  Headings inside code blocks do not count. An empty section counts as absent.

### Planning and its review

- The planning skill's Conceptual visualizations and Spec explainer sections
  give way to one Design review section. Planning no longer requires `show-me`.
- The Planning reviewer checks each part against the document in scope, and each
  file and signature against the plan's tasks and the code. A wrong entry, or a
  missing material change, is a blocker.
- The review is part of the document body, so the existing record hash covers
  it.

### What is removed

- The `patchmill-spec-explainer` skill. `patchmill skills update` already
  deletes files that leave the pack.
- The `patchmill_ask_spec_explainer` tool and the envelope's Spec explainer
  fact.
- The `spec-explainer` label definition. Patchmill does not delete the label
  from a host. `labels.specExplainer` was in release 1.4.0, so an old config
  must still load. It joins the retired label keys that Patchmill accepts and
  ignores.

Old explainer and show-me pages stay in Git and still open from their chips.

## Calls made while writing this

These were not in the conversation:

- The review is a section of the document, not a separate file.
- `show-me` stays in the skill pack, so a person can still ask for it.
- The limits: five decisions, 12 boxes, and about 400 words.
- The name "Design review" is close to "Planning review". The glossary will say
  that the first is a section and the second is a reviewer's assessment.

## Acceptance criteria

1. The Spec or Plan chip of a document with a Design review opens on that
   review. One click shows the full document, and one click returns.
2. A document without a Design review opens as it does today.
3. Mermaid diagrams render in the review, and diff lines are marked and
   coloured.
4. The switch works from the keyboard and tells a screen reader which view is
   on.
5. The planning skill requires every part of the section, for specs and plans.
6. The Planning review brief makes a wrong or incomplete review a blocker.
7. No Planning session asks about, or is told about, a spec explainer.
8. A config with `labels.specExplainer` loads, and the value is not kept.
9. Old explainer and show-me pages still open.
