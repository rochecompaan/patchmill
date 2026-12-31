# PR Review Loop

`pr-review-loop` moves agent code review to the author's side, before a person
reviews the PR. The author runs up to five rounds of fresh agent review and
fixes on an open PR. The skill fixes what it finds without asking, asks only
about the items that need a person, and records every finding in the PR
description.

This replaces the pattern where a reviewer's agent posts a review, the author's
agent answers it, and people pass messages between agents.

## What it does

1. Checks that the PR is open, the branch is pushed, and the working tree is
   clean.
2. Runs up to five rounds. Set another limit with `review.maxRounds` in
   `patchmill.config.json`, or name it when you start the skill. Each round
   starts a fresh reviewer on the whole branch, fixes the findings with one
   commit each, validates, and pushes. Reviewers use only the models the project
   or the author allows. Model families alternate between rounds when more than
   one is allowed. Reviewers grade each finding by its trigger and its cost if
   wrong, and fixes prefer the smallest mechanism.
3. Compares the change with its system design: the approved system design page
   if there is one, otherwise the spec, and otherwise the issue.
4. Stops after a clean round or at the limit. If the last fixes were not
   reviewed, one fresh reviewer checks only those fixes.
5. Writes a "Review evidence" section into the PR description after every round,
   so an interrupted run can be picked up from the PR.
6. Asks once, at the end, about the items that need a decision: for example, a
   serious finding that it wants to skip, a fix that goes against the system
   design, or a fix that adds a new mechanism. Each question explains the
   problem, why it matters, and a recommendation, so the author can decide
   without reading the report. Often there is nothing to ask.

A caller such as Patchmill can run it. Then the loop itself never asks, and it
creates an issue only when an answer picks one. It returns the open decisions to
the caller. In an interactive Issue run the worker asks the maintainer. In an
unattended run the decisions wait at the top of the PR. The skill works on
GitHub and Forgejo (`references/hosts.md`).

Run it again after you push code changes, for example in answer to a human
reviewer. Each run adds its rounds to the same evidence section.

## What it writes

A "Review evidence" section in the PR description, between hidden markers. A
human reviewer sees the result of the latest run, the commit the evidence
covers, and a short handover:

- the decisions that wait for an answer;
- what to try, with screenshots when the change is visible;
- the differences from the system design, and whether a person approved the
  system design;
- what was left out because the requirements exclude or postpone it;
- one line that counts everything handled without the author.

Each item is written in full sentences for a reader who has not seen the review:
what goes wrong and for whom, and what was done and why.

A collapsed review log holds the rest: the rounds, every finding, and the
validation results.

Each round's full reviewer report goes in its own collapsed PR comment, not in
the description, so the description stays well below GitHub's size limit. The
rounds table links each report. These comments are the only ones the skill
posts.

See [`assets/evidence-template.md`](assets/evidence-template.md).

## Install

### With Patchmill

Patchmill ships this skill. `patchmill init` and `patchmill skills update`
install it at `.patchmill/skills/pr-review-loop/`, next to
`patchmill-implementation`. The Patchmill implementation phase calls it
(`SKILL.md` section 12). During the review wait, the maintainer can also start
it in the chat on the same pull request.

### For a project

Copy this folder into the project and link it for Claude Code:

```bash
mkdir -p .agents/skills .claude/skills
cp -R /path/to/patchmill/skills/pr-review-loop .agents/skills/
ln -s ../../.agents/skills/pr-review-loop .claude/skills/pr-review-loop
```

Pi and other Agent Skills tools read `.agents/skills/`. Claude Code reads
`.claude/skills/`.

Then add the text in
[`assets/pr-review-guidance.md`](assets/pr-review-guidance.md) to the project's
`AGENTS.md` or contributor docs.

### For yourself

Link the folder into your personal skills directory:

```bash
mkdir -p ~/.agents/skills ~/.claude/skills
ln -s /path/to/patchmill/skills/pr-review-loop ~/.agents/skills/pr-review-loop
ln -s /path/to/patchmill/skills/pr-review-loop ~/.claude/skills/pr-review-loop
```

## Guidance for human reviewers

Agent correctness review happens on the author's side, before a person reviews
the PR.

- Authors run the `pr-review-loop` skill before they request human review. They
  run it again after they push code changes, including changes made in answer to
  a human reviewer.
- We strongly recommend that human reviewers do not run agents for correctness
  reviews or post agent-written reviews. The author's loop already covers
  correctness, and agent reviews on the PR bring back the back-and-forth between
  agents that the loop replaces.
- Human reviewers check that the "Evidence head" commit in the PR's "Review
  evidence" section matches the PR head. They read the handover: the decisions,
  what to try, the differences from the system design, and what was left out.
  Then they look at what smells off, maintainability, and fit with the spec.
- A reviewer who doubts the evidence asks the author to run another loop.

## Sources

Patchmill's copy starts from roche-pi commit `0551b43` ("improve pr-review-loop
rulings and recovery"). Patchmill added the caller facts, the four groups, the
handover, the fix check, trusted recovery, the Finding ID rule, and the Forgejo
commands.

The reviewer prompt is adapted from
[Superpowers](https://github.com/obra/superpowers) (MIT). The review criteria
are adapted from [Patchmill](https://github.com/rochecompaan/patchmill), with
its author's permission.
