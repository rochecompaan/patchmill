# PR Review Loop

`pr-review-loop` moves agent code review to the author's side, before a person
reviews the PR. The author runs up to three rounds of fresh agent review and
fixes on an open PR, and the skill records every finding and how it was handled
in the PR description.

This replaces the pattern where a reviewer's agent posts a review, the author's
agent answers it, and people pass messages between agents.

## What it does

1. Checks that the PR is open, the branch is pushed, and the working tree is
   clean.
2. Runs up to three rounds. Each round starts a fresh reviewer on the whole
   branch, fixes accepted findings with one commit each, validates, and pushes.
   Reviewers use only the models the project or the author allows. Model
   families alternate between rounds when more than one is allowed. Reviewers
   grade each finding by its trigger and its cost if wrong, and fixes prefer the
   smallest mechanism.
3. Asks the author to approve every declined or deferred finding. Each request
   explains the problem, why it matters, and a recommendation, so the author can
   decide without reading the report. The author chooses to go through them one
   by one or all at once. "Approve all" or a standing ruling such as "fix every
   Minor finding" is enough.
4. Stops after a clean round or after three rounds.
5. Writes a "Review evidence" section into the PR description after every round,
   so an interrupted run can be picked up from the PR.
6. Asks which deferred findings should become issues.

A caller such as Patchmill can run it in unattended mode. Then the agent rules
on each item itself, records each ruling as awaiting the author, never asks
questions, and never creates issues. The next interactive run asks the author to
confirm or change those rulings. The skill works on GitHub and Forgejo
(`references/hosts.md`).

Run it again after you push code changes, for example in answer to a human
reviewer. Each run adds its rounds to the same evidence section.

## What it writes

A "Review evidence" section in the PR description, between hidden markers. A
human reviewer sees only a short summary:

- the result of the latest run and the commit the evidence covers;
- what the human reviewer should check;
- the fixed Critical and Important findings, and a count of Minor fixes;
- one line for each declined or deferred finding.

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
`patchmill-implementation`. The Patchmill implementation phase runs it in
unattended mode (`SKILL.md` section 12). During the review wait, the maintainer
can run it in its normal interactive mode on the same pull request.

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
  evidence" section matches the PR head. They read the visible summary: the
  items to check, the fixes, and the declined and deferred findings. Then they
  look at what smells off, maintainability, and fit with the spec.
- A reviewer who doubts the evidence asks the author to run another loop.

## Sources

Patchmill's copy starts from roche-pi commit `0551b43` ("improve pr-review-loop
rulings and recovery"). Patchmill added the caller facts, unattended mode,
trusted recovery, the Finding ID rule, and the Forgejo commands.

The reviewer prompt is adapted from
[Superpowers](https://github.com/obra/superpowers) (MIT). The review criteria
are adapted from [Patchmill](https://github.com/rochecompaan/patchmill), with
its author's permission.
