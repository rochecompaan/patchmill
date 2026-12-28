import type { IssueComment } from "../../host/types.ts";

type SampleText = {
  body: string;
  comments?: readonly Pick<IssueComment, "author" | "body" | "createdAt">[];
};

/** Markdown for `--sample`, by issue number. The people are not real. */
export const sampleIssueTexts: Readonly<Record<string, SampleText>> = {
  "298": {
    body: "`patchmill status` shows active and stopped runs. It should also show which issues run next, and in which order.",
  },
  "282": {
    body: "I like to review my pull requests myself before I ask someone else. This is even more important when an agent wrote them.",
    comments: [
      {
        author: "sample-maintainer",
        createdAt: "2026-10-03T17:21:44Z",
        body: `<!-- patchmill:kernel-comment -->

## What we still need from you

1. Is one setting for the repository enough? Which value must be the default: draft, or ready for review?
2. Does this apply only to implementation pull requests, or also to **spec** and **plan** pull requests?

The issue keeps the label \`needs-info\` until these decisions are clear.`,
      },
      {
        author: "sample-reporter",
        createdAt: "2026-10-03T20:46:34Z",
        body: "> Is one setting for the repository enough?\n\nYes, with ready for review as the default.",
      },
    ],
  },
  "262": {
    body: "Implementation cleanup stops when the worktree has ignored files, such as `node_modules`. It should remove them, as it did before #243.",
    comments: [
      {
        author: "sample-maintainer",
        createdAt: "2026-09-28T08:12:00Z",
        body: "Which ignored files were in the worktree when cleanup stopped? Please add the output of `git status --ignored`.",
      },
    ],
  },
  "227": {
    body: `## Problem

The cost report in a pull request counts only the run that created the pull request. When an issue needs more than one run, the report leaves out the earlier ones.

## Expected

- Count every run of the issue.
- Say how many runs the total includes.`,
  },
  "206": {
    body: "Let an issue ask for its own planning documents, such as a mockup or a diagram, before the work starts.",
  },
  "233": {
    body: "Add the SQLite event ledger that later work uses to record runs, usage and costs in each clone.",
  },
  "268": {
    body: "After Patchmill creates the pull request, the `planning-pr-v1` check rejects a short commit ID. It should accept a unique one.",
  },
  "194": {
    body: "Run the quality checks in CI. Compare the results with a baseline, so that only new problems fail the build.",
  },
  "177": {
    body: "Ask a second agent to look for faults in the spec and the plan before a person reads them.",
  },
  "250": {
    body: "`run-once` and `run-once --dry-run` can choose different issues. Planning work that waits for a review can also keep other issues from starting.",
  },
  "210": {
    body: "Issues that change the user interface need a design step, and a design review by an agent that did not write the code.",
  },
  "276": {
    body: "`run-once` does not tell the agent who wrote a comment. Answers from a trusted owner then look like text from a stranger.",
  },
  "263": {
    body: "The last validation step used a timeout of two minutes. Slow host checks need the full time from the configuration.",
  },
  "231": {
    body: "Give every run one identity type, and turn each result into the same outcome type.",
  },
  "173": {
    body: "A blocked card shows only a red mark. Show the reason on the card, so that nobody has to open the log.",
  },
  "247": {
    body: `## Summary

The implementation prompt does not explain that \`maxSubagentSpawnsPerRun\` is a budget for the **whole** workflow. An agent that sets it to the size of the current group of subagents has nothing left for repairs and later reviews.

## Steps to reproduce

1. Use an implementation skill that starts more than one group of subagents.
2. Let a review find a fault after the first group.
3. The repair cannot start, and the run ends blocked.

\`\`\`js
// The budget is spent after the first reviews.
subagent({ workflow: "parallel", args: { tasks }, options: { maxSubagentSpawnsPerRun: 4, globalConcurrencyLimit: 3 } });
\`\`\`

## Limits

| Setting | What it limits | When a place becomes free | Safe value for a run with repairs |
| ------- | -------------- | ------------------------- | --------------------------------- |
| \`maxSubagentSpawnsPerRun\` | All launches in one workflow | Never | Do not set it |
| \`globalConcurrencyLimit\` | Subagents that run at the same time | When a subagent ends | Any |

## Acceptance criteria

- The prompt tells the agent to leave \`maxSubagentSpawnsPerRun\` unset.
- The prompt explains the difference between the two settings.`,
    comments: [
      {
        author: "sample-maintainer",
        createdAt: "2026-09-22T09:14:00Z",
        body: "The code agrees with the report: `formatNonInteractiveSubagentOrchestration` says nothing about budgets. This is ready for an agent.",
      },
      {
        author: "sample-reporter",
        createdAt: "2026-09-22T11:02:00Z",
        body: "This is the session with the fault:\n\n.patchmill/runs/issue-247/run-2026-09-21T16-40-12-000Z-pi-sessions/implementation/2026-09-21T16-52-31-482Z_01997a1c-5f1e-7d0b-9a53-6d2f1f0c8e44.jsonl",
      },
      {
        author: "sample-maintainer",
        createdAt: "2026-09-23T07:45:00Z",
        body: "Thank you. One line in the prompt is enough. We do not need to change the skills.",
      },
    ],
  },
  "232": {
    body: "Let a person stop a run. Patchmill should finish the current step, save its state and release the lock.",
  },
  "234": {
    body: "Read the token use of each Pi session, and store it in the event ledger in one format.",
  },
  "236": {
    body: "Add the part of `patchmill run` that chooses the next issue again and again, until a person stops it.",
  },
  "901": {
    body: "This sample shows a paused run.",
  },
};
