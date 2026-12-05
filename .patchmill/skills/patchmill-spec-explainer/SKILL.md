---
name: patchmill-spec-explainer
description:
  Use when a person asks for an explainer of a spec, or wants to understand the
  code change a spec describes. Produces one self-contained HTML page next to
  the spec, with a structure diagram and interactive parts where they help.
---

# Spec explainer

Turn one spec into one HTML page that helps a person understand the code change
the spec describes: which types and functions change and how they relate, how
behavior differs before and after, what happens in the edge cases, and how the
change is proved.

The page is a teaching tool, not a copy of the spec. Every claim on it must
trace to the spec, the issue, or the code. When the code and the spec disagree,
say so on the page.

## Inputs

- A spec path, or an issue number. For an issue number, find the spec under the
  specs directory (usually `docs/specs/*-issue-<N>-*-design.md`). If there is
  more than one candidate, ask which one.
- The repository at its current commit.

## Output

One file next to the spec: the spec's basename without `.md`, plus
`-explainer.html`. For `docs/specs/2026-11-29-issue-438-topic-design.md`, write
`docs/specs/2026-11-29-issue-438-topic-design-explainer.html`. Replace the same
file when you revise it.

The file must:

- open directly from disk, with all styles and scripts inline, and load nothing
  from the network: no CDN, font service, image host, or build step;
- work in light and dark mode, and on desktop and narrow screens;
- work from the keyboard, with visible focus, for every control;
- contain no generated timestamps;
- name the issue, the spec file, and the commits it was built from.

Do not edit the spec or any other approved document. At the end, offer to link
the page from the spec's `## Companion artifacts` section.

Do not open a browser for the person or start a server during unattended work.

## Workflow

### 1. Find the build state

Read the spec and its issue. Then find out how far the code has come:

- the commit that added the spec (`git log --diff-filter=A -- <spec>`);
- the implementing commits or pull request (search the log for the issue number,
  and the files the spec names);
- later commits that change the same code.

The state is one of: **not built**, **partly built**, or **implemented**. Use it
in the headline chips.

### 2. Collect facts from the code

Read the code the spec names, and the code that calls it. Write down what the
page will state: types, signatures, call paths, config keys, error text, and
tests. Copy user-visible text (prompts, messages, comments) from the code, not
from memory.

For an implemented spec, diff the implementing commits. Draw the code as of the
implementation, and collect differences for "Since this spec": both where the
implementation did not follow the spec, and where later commits changed the
behavior the spec describes. Later edits to nearby code count only when they
change that behavior.

### 3. Choose the parts

Read `references/anatomy.md`. Every page has the headline with chips, **Shape of
the change**, and **Proof**. Add each optional part only when its "when"
condition holds. Note in one line why each optional part is in or out; you
report this at the end.

Prefer fewer, better parts. A one-line fix gets a short page.

### 4. Write the draft

Copy `assets/skeleton.html` to a scratch draft outside the repository. Fill in
every `TODO` and delete the optional comments you do not use. Number sections in
page order.

Write in plain language: short sentences, active voice, familiar words, and
technical terms only where they are exact. Explain a term at first use. Keep
section intros to two or three sentences that say what the reader will see.

**Structure diagram.** Build the data for `StructureDiagram.mount` (documented
at the top of `assets/structure-diagram.js`):

- Show only the classes, functions, types, and modules the spec touches, plus
  the unchanged ones a reader needs to follow the relations. It is not a class
  diagram of the system.
- Put layers in columns (`lanes`), with calls flowing left to right.
- Keep to about 15 boxes. Fold minor functions into member rows of their
  callers, for example `+ verifyOutcome: stallBlock → failure`.
- Mark boxes and members `new`, `changed`, or `removed`. Give a changed member
  its old text in `b`, so Changes shows it struck through.
- Use the edge kinds as defined: `call`, `impl`, `data` (reads or returns), and
  `provide`. When several edges say the same thing, draw one labelled edge.
- Give every box a `note` on its role in this change, and notes on the members
  that matter. Unchanged boxes say why they are shown.
- Place boxes by hand (`x`, `y`). Leave about 40 px between boxes in a column so
  changed members have room.
- Keep the canvas at most about 1420 units wide and 860 high. At that size it
  fits the page width with readable text. Do not override the canvas
  `min-width`; if the diagram does not fit, fold more boxes into rows or drop
  boxes the reader does not need.
- Write each `note` for a reader who has not read the code: what the box does in
  this change, not what the code says.

**Simulators.** Add one only when the new rules have branches worth exploring.
Otherwise use static before/after views. Put the rules in one pure function
(inputs in, result out), separate from the rendering code, and name the real
function it copies in a comment. Use realistic data from the repository: real
labels, config keys, and messages.

**Specs that are not built.** Show the code that exists today next to the shape
the spec proposes. Name the diagram views
`{ before: "Today", after: "Proposed" }`. Use the chip "not built". Leave out
"Since this spec", and list in Proof the tests the spec asks for.

### 5. Assemble and check

Run the scripts from this skill's directory:

```sh
node <skill-dir>/scripts/assemble.mjs <draft.html> <spec-basename>-explainer.html
node <skill-dir>/scripts/check-explainer.mjs <spec-basename>-explainer.html
```

`assemble.mjs` inlines the shared CSS and the diagram renderer. It warns if any
`TODO` is left; remove them all. `check-explainer.mjs` checks that the page
loads no files and nothing from the network, then, in headless Chromium, that it
has no page errors after each diagram view, each box click, and each button,
checkbox, radio, select option, and range end, and that no diagram boxes
overlap. It writes only to a temp directory. Fix every `FAIL` and run it again.

The check does not cover keyboard use or deep links. Check those by hand: tab to
each control, use it with Enter or Space, and open each deep link you provide.

If Chromium is not installed, the browser checks are skipped. Say so in the
report. Do not claim the page was checked in a browser.

If you can take screenshots, look at the diagram in each view. The check finds
overlapping boxes, but not edges that cross labels or a layout that reads badly.

**Check simulators against the code.** For an implemented spec, write a
temporary script outside the repository that imports the real function, runs it
and the page's pure function on the same cases (every branch, plus the sample
data on the page), and compares the results. Fix the page until they agree.
Delete the script. In Proof, name the real function and the number of cases. If
the check cannot run, for example because the code needs a live service, say so
next to the simulator.

When the real function is async or works on files, run it against fixtures in a
temporary directory and compare what can be observed: return values, files
written, and errors. When the page tells apart cases that the code does not (for
example, two reasons for one `undefined` result), say in the comparison script
how the page's cases map to the code's results, and say on the page that the
distinction is for the reader.

### 6. Report

Tell the person:

- the path of the page;
- the build state and the commits the page reflects;
- the parts you chose, and in one line each, why you left out the others;
- the checks that ran and their results, including simulator checks, and
  anything not checked;
- anything on the page where the code and the spec disagree.

Then offer to add a link to the page in the spec's `## Companion artifacts`
section.
