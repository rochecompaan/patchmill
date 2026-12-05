# Spec explainer skill

## Problem

A Patchmill spec says what will change and why, in prose. A reviewer who wants
to understand the change must still rebuild the picture in their head: which
types and functions move, how the new behavior differs from the old, what
happens in the edge cases, and how the work is proved. The show-me companion
that Planning writes is a single small diagram. It does not answer these
questions for a larger change.

## Goal

Add a skill, `patchmill-spec-explainer`, that turns one spec into one HTML page
that helps a human understand the code change the spec describes. The page is
interactive where interaction teaches something, and static where it does not.

The three pages in `docs/mockups/spec-explainer/` are the reference examples:

| Example                    | Kind of change     | Main interactive part              |
| -------------------------- | ------------------ | ---------------------------------- |
| `issue-440-explainer.html` | Small bug fix      | Pick an API response, see the path |
| `issue-438-explainer.html` | New pipeline stage | Selection lab on a sample backlog  |
| `issue-319-explainer.html` | Behavior over time | Predict-then-play timelines        |

## Who uses it and when

- A person asks for it, for example "explain the spec for #438", or an agent
  applies it when a person asks for an explainer.
- It works for specs that are implemented, partly implemented, or not yet built.
- It ships in the Patchmill skill pack, so `patchmill init` installs it into
  `.patchmill/skills/patchmill-spec-explainer`.
- This change does not run it automatically in any Patchmill stage. See "Out of
  scope".

## Output

One file next to the spec. Its name is the spec's basename without `.md`, plus
`-explainer.html`:

```text
docs/specs/2026-11-29-issue-438-select-issues-…-design.md
docs/specs/2026-11-29-issue-438-select-issues-…-design-explainer.html
```

The file opens directly from disk. Styles and scripts are inline. It loads
nothing from the network: no CDN, font service, or build step. It works in light
and dark mode, on desktop and on a narrow screen, and every control works from
the keyboard. It has no generated timestamps.

The skill does not edit the spec. At the end it reports the path and offers to
add a link to the spec's `## Companion artifacts` section.

## Page anatomy

Every page has a headline with chips, the Shape of the change, and Proof. The
other parts appear only when the change needs them, so a small fix gets a short
page.

| Part                | Purpose                                                                                    | When                                       |
| ------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------ |
| Headline + chips    | One sentence on what changes. Chips for size, boundaries, and build state.                 | Always                                     |
| Shape of the change | Diagram of only the types and functions the spec touches, with Before / After / Changes.   | Always                                     |
| Before / after      | The same flow both ways, with the changed step marked.                                     | A flow changes at one clear point          |
| Try it (simulator)  | A small JS copy of the new rules, run on realistic data that the reader changes.           | The rules have branches worth exploring    |
| Predict first       | Ask a question, hide the answer until the reader commits.                                  | Behavior that surprises or unfolds in time |
| Change map          | Files grouped by layer, marked new, changed, or unchanged on purpose, linked to decisions. | More than a few files change               |
| Who does what       | The call order across modules for each path.                                               | Several modules take part in one path      |
| Ripples             | Effects outside the obvious files: other callers, costs, behavior shifts.                  | There are any                              |
| Since this spec     | Where the code now differs from the spec.                                                  | Implemented specs with later changes       |
| Proof               | The tests that check each acceptance criterion, and what is not automated.                 | Always                                     |

## Decisions

### D1. Simulators only where rules branch, and checked against the code

A simulator is the strongest teaching tool, but it is a second copy of the rules
and can be wrong. The skill adds one only when the rules have branches worth
exploring. Otherwise it uses static before/after views.

When the spec is implemented, the simulator's rules live in one pure function.
Before finishing, the skill runs that function and the real code on the same
cases in a temporary script and compares the results. It does not commit the
script. The Proof section says which real function the simulator was checked
against and on how many cases. If the check cannot run, the page says so next to
the simulator.

### D2. Specs that are not built yet

The page shows the code that exists today next to the shape the spec proposes.
The Before view of the diagram is the current code, and the After view is the
proposal, labelled "proposed". The headline chip says "not built". There is no
"Since this spec" section, and Proof lists the tests the spec asks for.

### D3. Location

The page is a sibling of the spec, named as in "Output". This matches the
`-show-me.html` convention that Planning uses.

### D4. The structure diagram

The diagram shows only the classes, functions, types, and modules that the spec
touches, plus the unchanged ones a reader needs to follow the relations. It is
not a class diagram of the system. The skill builds it with the bundled
renderer, `assets/structure-diagram.js`, so every page reads the same way:

- three views: Before, After, and Changes (the default);
- boxes marked new, changed, or removed; inside a box, members marked `+`, `~`,
  or `−`, and a changed member shows its old text struck through;
- four relation styles: calls, implements, reads/returns, and provides;
- clicking a box fades unrelated boxes and explains the box's role in the
  change.

Layout rules, learned while making the examples:

- Put layers in columns, with calls flowing left to right.
- Keep to about 15 boxes. Fold minor functions into rows of their callers.
- Draw one labelled edge instead of several crossing ones when they say the same
  thing.
- For an implemented spec, draw the code as of the spec's implementation, and
  put later changes in "Since this spec".
- Check that no two boxes overlap and that every box is inside the canvas.

## Skill contents

```text
skills/patchmill-spec-explainer/
  SKILL.md                     workflow and rules
  references/anatomy.md        each part: purpose, when to use, how to build it
  assets/explainer.css         shared tokens and section styles
  assets/structure-diagram.js  the diagram renderer
  assets/skeleton.html         page skeleton with include markers
  scripts/assemble.mjs         inlines the assets into a draft page
  scripts/check-explainer.mjs  checks a finished page
```

`assemble.mjs` replaces include markers in a draft with the asset contents, so
the agent does not copy the renderer by hand. `check-explainer.mjs` checks the
finished page:

- static checks: no network URLs in `src`, `href`, or CSS `url()`, except plain
  links the reader clicks; no leftover include markers;
- in headless Chromium, when it is installed: no console errors on load, or
  after clicking every diagram view and every box; no overlapping boxes, and
  every box inside the canvas.

If Chromium is not installed, the script runs the static checks, says that the
browser checks were skipped, and the skill reports that.

## Workflow

1. Read the spec and its issue. Find the build state: the spec's commit, the
   implementing commits or pull request, and any later commits that touch the
   same code.
2. Read the code the spec names. Collect the facts the page will state: types,
   signatures, call paths, tests. Every claim on the page must trace to the spec
   or the code.
3. Choose the parts from the anatomy table. Write down why each optional part is
   in or out.
4. Write the draft from the skeleton. Build the diagram data. Write simulators
   as pure functions.
5. Assemble the page, run the checks, and fix what they report. For an
   implemented spec, check simulators against the real code (D1).
6. Report the path, the parts chosen, the checks run and their results, and
   anything not checked. Offer to link the page from the spec.

## Out of scope

- Running the skill automatically in the Planning stage.
- Showing `-explainer.html` pages as their own kind in the web viewer.
- Editing the spec or other approved documents.

Each can follow once the skill has been used on a few more specs.

## Acceptance criteria

1. `skills/patchmill-spec-explainer/` contains the files listed in "Skill
   contents", and `patchmill init` installs them.
2. A page assembled from the skeleton opens from disk with no network access and
   passes `check-explainer.mjs`.
3. The three mockup pages pass the browser checks of `check-explainer.mjs`.
4. The check script reports an overlapping box, a network script, and a page
   error when given a page that has them.
5. The skill text tells the agent how to apply D1–D4 and the workflow above.
6. The installed-pack documentation lists the new skill.

## Verification

The skill text and assets are documentation and static files, so they get no new
automated tests (Testing Value Gate). Verification is:

- the existing installer tests, which install every name in `PATCHMILL_SKILLS`;
- running `assemble.mjs` and `check-explainer.mjs` on the skeleton, on the three
  mockups, and on a deliberately broken page;
- `npm run lint` and `npm test`.
