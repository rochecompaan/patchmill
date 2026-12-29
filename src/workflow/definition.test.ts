import assert from "node:assert/strict";
import { test } from "node:test";
import { parseWorkflow, WorkflowDefinitionError } from "./definition.ts";

const EXAMPLE = `name: bug-fix
description: Fix a bug without a spec or a plan.

steps:
  - id: create-worktree
    run: $PATCHMILL_SCRIPTS/workspace
    sets: [BRANCH, WORKTREE]

  - id: fix
    prompt: Reproduce the bug, fix it, and open a pull request.
    skill: .patchmill/skills/bug-fix
    cwd: $PATCHMILL_WORKTREE
    agent_chooses:
      fixed:
        when: The pull request is open and its tests pass.
        guard: $PATCHMILL_SCRIPTS/pr-check
        goto: wait-for-merge
      unclear:
        when: The issue does not say enough to reproduce the bug.
        end: needs-info

  - id: wait-for-merge
    wait: $PATCHMILL_SCRIPTS/pr-merged
    exit_codes:
      0: { name: merged, goto: review-result }
      1: { name: open, keep_waiting: true }
      3: { name: closed, end: unsuitable }

  - id: review-result
    ask: The fix is merged. Is the bug gone?
    unattended: fixed
    maintainer_chooses:
      fixed: { label: "Yes, clean up", goto: cleanup }
      broken: { label: "No, stop here", end: needs-info }

  - id: cleanup
    run: $PATCHMILL_SCRIPTS/cleanup
    exit_codes:
      0: { name: cleaned, end: done }
      1: { name: kept, end: done }
`;

const parse = (text: string, folder = "flow") =>
  parseWorkflow({ text, file: "workflow.yaml", folder });

const flow = (steps: string, head = "name: flow\ndescription: A flow.\n") =>
  `${head}steps:\n${steps.replace(/^/gm, "  ")}`;

function problems(text: string): string[] {
  try {
    parse(text);
  } catch (error) {
    assert.ok(error instanceof WorkflowDefinitionError, String(error));
    assert.equal(error.message, error.problems.join("\n"));
    return error.problems;
  }
  return [];
}

test("loads the example of the spec", () => {
  const definition = parse(EXAMPLE, "bug-fix");
  assert.equal(definition.name, "bug-fix");
  assert.equal(definition.description, "Fix a bug without a spec or a plan.");
  assert.deepEqual(definition.steps, [
    {
      id: "create-worktree",
      kind: "run",
      script: "$PATCHMILL_SCRIPTS/workspace",
      sets: ["BRANCH", "WORKTREE"],
      exits: [{ name: "done", code: 0, target: { goto: "fix" } }],
    },
    {
      id: "fix",
      kind: "prompt",
      prompt: "Reproduce the bug, fix it, and open a pull request.",
      skill: ".patchmill/skills/bug-fix",
      cwd: "$PATCHMILL_WORKTREE",
      exits: [
        {
          name: "fixed",
          when: "The pull request is open and its tests pass.",
          guard: "$PATCHMILL_SCRIPTS/pr-check",
          target: { goto: "wait-for-merge" },
        },
        {
          name: "unclear",
          when: "The issue does not say enough to reproduce the bug.",
          target: { end: "needsInfo" },
        },
      ],
    },
    {
      id: "wait-for-merge",
      kind: "wait",
      script: "$PATCHMILL_SCRIPTS/pr-merged",
      sets: [],
      exits: [
        { name: "merged", code: 0, target: { goto: "review-result" } },
        { name: "open", code: 1, target: "keep-waiting" },
        { name: "closed", code: 3, target: { end: "unsuitable" } },
      ],
    },
    {
      id: "review-result",
      kind: "ask",
      question: "The fix is merged. Is the bug gone?",
      unattended: "fixed",
      exits: [
        {
          name: "fixed",
          label: "Yes, clean up",
          target: { goto: "cleanup" },
        },
        {
          name: "broken",
          label: "No, stop here",
          target: { end: "needsInfo" },
        },
      ],
    },
    {
      id: "cleanup",
      kind: "run",
      script: "$PATCHMILL_SCRIPTS/cleanup",
      sets: [],
      exits: [
        { name: "cleaned", code: 0, target: { end: "done" } },
        { name: "kept", code: 1, target: { end: "done" } },
      ],
    },
  ]);
});

test("fills in the one exit of a short step", () => {
  const { steps } = parse(
    flow("- id: one\n  run: 'true'\n- id: two\n  prompt: Do it."),
  );
  assert.deepEqual(
    steps.map((step) => step.exits),
    [
      [{ name: "done", code: 0, target: { goto: "two" } }],
      [{ name: "done", target: { end: "done" } }],
    ],
  );
});

test("reports every problem with file and field", () => {
  const found = problems(
    flow(`- id: fix
  prompt: Fix it.
  agent_chooses:
    fixed: { when: Fixed., goto: wait }
- id: build
  run: make
  timeout: 5
- id: both
  run: make
  ask: Continue?
`),
  );
  assert.deepEqual(found, [
    'workflow.yaml: steps.fix.agent_chooses.fixed.goto: no step "wait"',
    "workflow.yaml: steps.build.timeout: unknown key",
    "workflow.yaml: steps.both: needs exactly one of run, prompt, ask, and wait, but has run and ask",
  ]);
});

const wait = (codes: string) => flow(`- id: w\n  wait: check\n${codes}`);
const ask = (rest: string) => flow(`- id: a\n  ask: Continue?\n${rest}`);
const prompt = (exit: string) =>
  flow(`- id: p\n  prompt: Go.\n  agent_chooses:\n    ok: ${exit}`);
const run = (rest: string) => flow(`- id: r\n  run: make\n${rest}`);

const rejected: [name: string, text: string, problem: RegExp][] = [
  [
    "a duplicate YAML key",
    run("  sets: [A]\n  sets: [B]"),
    /^workflow\.yaml: steps\.r\.sets: duplicate key$/,
  ],
  [
    "a duplicate step id",
    flow("- { id: a, run: x }\n- { id: a, run: y }"),
    /steps\.a\.id: duplicate step/,
  ],
  [
    "a duplicate exit name",
    run(
      "  exit_codes:\n    0: { name: x, end: done }\n    1: { name: x, end: done }",
    ),
    /steps\.r\.exit_codes\.1\.name: duplicate exit "x"/,
  ],
  [
    "a duplicate label",
    ask(
      "  maintainer_chooses:\n    a: { label: Yes, end: done }\n    b: { label: Yes, end: done }",
    ),
    /steps\.a\.maintainer_chooses\.b\.label: duplicate label "Yes"/,
  ],
  [
    "an alias",
    flow("- &a { id: a, run: x }\n- *a"),
    /steps\[1\]: YAML aliases are not allowed/,
  ],
  [
    "a custom tag",
    run("  cwd: !env HOME"),
    /steps\.r\.cwd: YAML tags are not allowed/,
  ],
  [
    "exit code 256",
    run("  exit_codes:\n    256: { name: x, end: done }"),
    /steps\.r\.exit_codes\.256: must be an exit code from 0 to 255/,
  ],
  [
    "a wait without keep_waiting",
    wait("  exit_codes:\n    0: { name: x, end: done }"),
    /steps\.w\.exit_codes: needs an exit with keep_waiting/,
  ],
  [
    "a wait with only keep_waiting",
    wait("  exit_codes:\n    0: { name: x, keep_waiting: true }"),
    /steps\.w\.exit_codes: needs an exit without keep_waiting/,
  ],
  ["a wait without exit_codes", wait(""), /steps\.w\.exit_codes: is required/],
  [
    "keep_waiting with a guard",
    wait(
      "  exit_codes:\n    0: { name: x, end: done }\n    1: { name: y, keep_waiting: true, guard: z }",
    ),
    /exit_codes\.1\.guard: not allowed with keep_waiting/,
  ],
  [
    "keep_waiting with goto",
    wait(
      "  exit_codes:\n    0: { name: x, end: done }\n    1: { name: y, keep_waiting: true, goto: w }",
    ),
    /exit_codes\.1: needs exactly one of goto, end, and keep_waiting/,
  ],
  [
    "keep_waiting outside a wait",
    run("  exit_codes:\n    1: { name: y, keep_waiting: true }"),
    /exit_codes\.1\.keep_waiting: unknown key/,
  ],
  [
    "goto and end together",
    prompt("{ when: Now., goto: p, end: done }"),
    /agent_chooses\.ok: needs exactly one of goto and end/,
  ],
  [
    "an exit without a target",
    prompt("{ when: Now. }"),
    /agent_chooses\.ok: needs exactly one of goto and end/,
  ],
  [
    "a missing when",
    prompt("{ end: done }"),
    /agent_chooses\.ok\.when: is required/,
  ],
  [
    "a missing label",
    ask("  maintainer_chooses:\n    a: { end: done }"),
    /maintainer_chooses\.a\.label: is required/,
  ],
  [
    "an ask without maintainer_chooses",
    ask(""),
    /steps\.a\.maintainer_chooses: is required/,
  ],
  [
    "an unattended that names no exit",
    ask(
      "  unattended: b\n  maintainer_chooses:\n    a: { label: Yes, end: done }",
    ),
    /steps\.a\.unattended: no exit "b"/,
  ],
  [
    "a fixed name in sets",
    run("  sets: [ISSUE]"),
    /steps\.r\.sets\[0\]: ISSUE is a fixed name/,
  ],
  [
    "a lowercase name in sets",
    run("  sets: [branch]"),
    /steps\.r\.sets\[0\]: must have capitals/,
  ],
  [
    "a cwd with another variable",
    run("  cwd: $HOME/x"),
    /steps\.r\.cwd: must be a path/,
  ],
  [
    "a bad status",
    prompt("{ when: Now., end: needsInfo }"),
    /agent_chooses\.ok\.end: must be done, needs-info, or unsuitable/,
  ],
  [
    "a bad step name",
    flow("- { id: Fix_It, run: x }"),
    /steps\[0\]\.id: must have only lowercase letters, digits, and hyphens/,
  ],
  [
    "a name that differs from the folder",
    flow("- { id: a, run: x }", "name: other\ndescription: d\n"),
    /^workflow\.yaml: name: must be "flow", the name of its folder$/,
  ],
  [
    "empty steps",
    "name: flow\ndescription: d\nsteps: []",
    /steps: needs one or more steps/,
  ],
  [
    "a missing key",
    "name: flow\nsteps: [{ id: a, run: x }]",
    /description: is required/,
  ],
  ["a file that is not a map", "- a", /^workflow\.yaml: must be a map$/],
  [
    "a tag on a key",
    flow("- id: a\n  !custom run: make"),
    /steps\.a\.run: YAML tags are not allowed/,
  ],
  ["broken YAML", "name: [flow", /^workflow\.yaml: line \d+: /],
];
for (const [name, text, problem] of rejected)
  test(`rejects ${name}`, () => {
    const found = problems(text);
    assert.equal(found.length, 1, found.join("\n"));
    assert.match(found[0]!, problem);
  });

test("accepts a step named like a built-in property", () => {
  const { steps } = parse(
    flow(
      "- id: constructor\n  prompt: Go.\n  agent_chooses:\n    constructor: { when: Now., goto: constructor }",
    ),
  );
  assert.deepEqual(steps[0]!.exits, [
    { name: "constructor", when: "Now.", target: { goto: "constructor" } },
  ]);
});
