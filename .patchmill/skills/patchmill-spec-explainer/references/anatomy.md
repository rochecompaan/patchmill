# Explainer page anatomy

Each part of an explainer page: what it is for, when to use it, and how to build
it. `assets/explainer.css` styles the shared classes named below.

## Always

### Headline and chips

- `.eyebrow`: issue number, "Change explainer", and the kind of change (small
  fix, new stage, behavior over time, refactor).
- `h1`: one sentence on what changes, in the reader's words. Describe the
  effect, not the code: "Merged planning PRs stay findable after Forgejo deletes
  their branch", not "Read head.label in mapPull".
- `.lead`: two to four sentences: the problem, its cause, and what the change
  does. Link the spec.
- `.chips`: the size and the boundaries. Use `.chip.add` for new files,
  `.chip.chg` for changed files, and plain chips for boundaries ("no interface
  change", "GitHub: untouched") and the build state ("implemented · ff5af41",
  "not built").

### Shape of the change

The structure diagram. See the rules in `SKILL.md`. The intro says which commit
the diagram reflects and which box to click first: the new owner of the
behavior, or the one changed line that matters.

### Proof

Heading: "Proof: how we know it works". A table of each acceptance criterion and
the test that checks it, with the test file and test name. Add a row for each
simulator check: "Simulator checked against `selectRunIssue` on 14 cases". Then
list what is not automated and how it was checked, or that it was not.

For a spec that is not built, list the tests the spec asks for and mark them
"planned".

## When the change needs them

### Before / after

**When:** a flow changes at one clear point.

Show the same chain of steps twice, with a toggle (`.seg` buttons with
`aria-pressed`). Mark the step that changes; in the Before view, show where the
flow breaks and fade the steps it never reaches. Under the chain, a `.verdict`
(`.bad` or `.good`) says the outcome in one sentence.

### Try it (simulator)

**When:** the new rules have branches worth exploring, for example input
mappings, ranking and filtering, or fallbacks.

- Keep the rules in one pure function, apart from the rendering code. Name the
  real function it copies in a comment.
- Start from a realistic case that shows the change. Offer presets for each
  branch, including failures: bad input, a missing field, a timeout, an
  override.
- Show the result and the reason for it: the line of code that ran
  (`pre .l.hl`), the rule that excluded an item, or the fallback that was taken.
- Check it against the real code before finishing (see `SKILL.md`).

### Predict first

**When:** behavior surprises the reader or unfolds over time, for example
retries, timeouts, or recovery.

Ask a question with two to four answers. Hide the result until the reader picks
one, then reveal it and say which answer was right and why. For behavior over
time, follow with a timeline the reader can play or scrub, showing the state at
each moment and the messages the code sends. Support deep links to a scenario
and time (`#scenario&t=45`) when there are several.

### Change map

**When:** more than a few files change.

Group files by layer. Mark each new, changed, or unchanged on purpose (an
unchanged file the reader might expect to change, and why it does not). Link
each file to the spec decisions it carries. Use the spec's decision IDs (D1, D2
…); if it has none, use the spec's section headings, not IDs you invent.
Clicking a file shows the key lines as a short diff (`pre .l.add` / `.l.del`).

List every non-test source file in the implementing diff. Put tests in one group
with a count, and leave out docs and generated files unless the change is about
them.

### Who does what

**When:** several modules take part in one path.

The call order across modules for each path, as a sequence of steps. One column
per module, one row per call. Show each path separately: the normal path, the
failure path, and the path with the feature off.

### Ripples

**When:** the change has effects outside the obvious files: other callers of a
changed function, a new cost, or a behavior shift elsewhere.

Use `.rip` cards, each with a `.tag`: `fix` (another bug goes away), `shift`
(behavior changes on purpose), or `none` (checked, and nothing changes). Name
the code and say what the reader would notice.

### Since this spec

**When:** the implementation did not follow the spec, or later commits changed
the behavior the spec describes.

Use two groups: "Shipped differently" (the implementing commits differ from the
spec) and "Changed later" (later commits). Later edits to nearby code belong
here only when they change the behavior the spec describes. For each difference:
what the spec says, what the code does now, and the commit or issue that changed
it. Keep the rest of the page true to the spec's implementation, and point here
from the places where the code has moved on.

## Interaction rules

- Every control is a `button`, `input`, or `select`, or has `tabindex="0"`, a
  role, and Enter and Space handlers.
- Show the current state of every toggle (`aria-pressed`, `aria-checked`).
- Announce changing results with `aria-live="polite"`.
- The page must make sense with no clicks: start each interactive part in the
  state that shows the change.
