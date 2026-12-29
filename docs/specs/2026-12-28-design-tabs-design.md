# A design page for every issue

## Intent

Developers approve work in the Patchmill web app, often without an IDE. They no
longer read code. They read evidence, reviews, file lists, and signatures. The
spec and plan are written for agents, and the spec explainer shows too much.

Each issue gets one design page. It shows only what the issue changes, so that a
developer can judge the design from the page alone.

## Goals

- A developer can approve a design without opening the spec, the plan, or the
  code.
- The page shows added, changed, and removed classes and methods.
- The page shows what changed after the design was approved.
- Every page has the same shape, whichever agent wrote it.

## Non-goals

- New sections in the spec or the plan. Superpowers owns those formats.
- Comparing the planned files and signatures with the finished pull request.
- TLA+ or Lean models. They describe behaviour, not classes, methods, or files.
- Pages for approved work that a session does not change.
- A kernel check that the page exists. A repository can use other planning
  skills, so the bundled planning skill and its reviewer own this rule.

## Approaches

1. **One page with tabs, built from data (chosen).** The agent writes JSON, and
   a script checks it and builds the HTML.
2. **One page with tabs, written as HTML by the agent.** The explainer works
   this way. Pages differ, limits are only advice, and the agent places each
   diagram box by hand. The #234 prototype first had an arrow behind three
   boxes.
3. **A separate file for each view.** This adds five buttons to every issue, and
   five files that can disagree.

## The page

The page has five tabs. They are always present, in this order:

| Tab            | Shows                                                                                              |
| -------------- | -------------------------------------------------------------------------------------------------- |
| System design  | A class diagram: modules, methods, and connections, with Today, Proposed, and Changes views        |
| Domain model   | The same diagram for domain terms and events, or a table of terms, or both                         |
| Business rules | A table of situations, today and proposed. Then what stays the same, and the gaps you would accept |
| Files          | Each product file, whether it is new, changed, or removed, and why. One line sums up the rest      |
| Decisions      | Up to five choices, each with the rejected option and the reason                                   |

- A tab with nothing to show is greyed out, still opens, and gives the reason in
  one line. Files always has content.
- Every mark has a word or a sign as well as a colour.
- The page is one HTML file that loads nothing from the network. It follows the
  light or dark theme.
- The file stands beside the spec. `X-design.md` gives `X-design-page.html`. A
  spec with another name, `X.md`, also gives `X-design-page.html`.

### Page data

The [mockup](../mockups/2026-12-28-design-tabs.html) holds a complete example in
its `page-data` script. The fields are:

```text
issue (number or null), title, summary, spec (path), base (commit)
system     { say, lanes[], boxes[], links[] }                or { none }
domain     { say, lanes[], boxes[], links[], terms[] }       or { none }
rules      { rows[{ situation, today, proposed }], same[], gaps[] }  or { none }
files      [{ state, path, why }]        otherFiles (text, optional)
decisions  [{ decision, insteadOf, why }]                    or { none }

box        { id, lane, kind, name, file, state, note?, members[]? }
member     { text, before?, state?, note?, id? }
link       { from, fromRow?, to, toRow?, kind?, state?, label? }
term       { term, state, meaning }
```

- `state` is `new`, `changed`, `removed`, or `same`. Files and terms cannot be
  `same`.
- A row is a member's `id`, or its text before the first `(` or `:`. `@head`
  means the box's title.
- `kind` on a link is `call` (the default), `impl`, `data`, or `provide`.
- `none` is the one-line reason for an empty tab.

The script refuses data that has an unknown or missing field, a link to a
missing box or row, a repeated `id`, row name, or link, a member with unmatched
brackets, or a value over a limit. A domain tab needs a diagram or a term. The
script names every problem at once.

| Limit                          | Value  |
| ------------------------------ | ------ |
| Columns in a diagram           | 4      |
| Boxes in a diagram             | 14     |
| Members in a box               | 10     |
| Links in a diagram             | 20     |
| Links between the same 2 boxes | 6      |
| Terms                          | 8      |
| Rules                          | 12     |
| "Same" lines, and "gaps" lines | 5 each |
| Files                          | 40     |
| Decisions                      | 5      |
| Characters in a member         | 60     |
| Characters in a link's label   | 14     |
| Characters in `summary`, `say` | 240    |
| Characters in any other text   | 180    |

A design that does not fit groups related modules in one box, or sums up files
in `otherFiles`.

A link to a new box or row must be new, and a link to a removed one must be
removed. Otherwise a view would show a link without its end. In the same way,
each member of a new box is new, and each member of a removed box is removed. A
changed member needs its old text in `before`. If only its behaviour changes, it
is `same`, with a note.

### Diagram layout

The agent names a column for each box and orders the boxes. The script does the
rest. Boxes fill their column. Lines run only in the space between columns and
between boxes, so a line never passes behind a box. The space is as wide as the
widest label. A new, changed, or removed line has the sign `+`, `~`, or `−`, so
that its meaning does not depend on colour.

### Changes since approval

Planning often settles details after the spec is approved. In the #234 prototype
it added a module, four more signatures, a connection, and a file. The page then
shows a small red dot on each affected tab. The same dot stands at the top of
that tab, beside the number of changes and a list of them that opens on a click.

- The script compares the approved page's data with the current data. The agent
  does not write the list.
- It compares boxes, signatures, links, terms, rules, files, and the options in
  each decision. It ignores wording, such as notes and reasons.
- A new or removed box is listed together with each of its signatures. A link is
  listed with its rows and its kind, so that two calls can be told apart. A
  removed entry has the names from the approved page.
- A link counts as changed when its label changes. Several links between the
  same two rows are compared one by one.
- The script refuses an approved page that belongs to another issue, also when
  an earlier build stored it.
- The page stores the approved data. Later builds keep it until a new approval
  replaces it.
- The tab itself shows only the dot. Its accessible name adds "changed since
  approval", so that a screen reader gives the same signal.
- If nothing changed, the page says so. Before any approval, it says nothing.

## In Patchmill

- **Web app:** a Design button comes first in the Planning group. It opens the
  page in the existing viewer, which is wider for this page: 1,440 px instead of
  860 px, or the full screen when that is narrower.
- **Approval question in the web app:** the question has an "Open design" button
  above the choices, because the header buttons can be out of view by then. A
  Web session always puts every document in the question. Only a small terminal
  moves them to a notification.
- **Title:** the viewer already shows the title, so the page hides its own title
  when it is inside the viewer.
- **Which version:** when the issue has a plan, the web app takes the page from
  the plan's branch. If it is not there, it takes the page from the spec's
  branch, or from another branch with the same version of the spec. A local
  branch that is behind its pushed branch does not count, for the page or any
  other document.
- **Version in the question:** the question names the version of the page, from
  the page's content. The "Open design" button is there only when the web app
  has that version. Another computer can push a newer page while the question is
  open, or rename or remove the page. The question then says that the page may
  have changed. The address of a page includes its content, so an old address
  never opens a newer page.
- **Terminal:** the approval question lists the page above the spec.
- Both find the page by its file name, so a missing link cannot hide it. A link
  to a design page never counts as a mockup or a second Design button.

## In Planning

- Planning builds the page with each new or materially revised spec, before the
  Planning review. The spec links it under `## Companion artifacts`.
- When the plan adds to or settles the design, Planning updates the page in the
  same session. It does not edit an approved spec to do this. A plan still
  cannot contradict an approved spec without the maintainer.
- If the page cannot be built, an interactive session asks the maintainer. An
  unattended session returns `needs-input`.
- The reviewer checks the page against the spec, the plan, and the code. A wrong
  entry or a missing material change is a blocker.
- The review record of the plan, or of the spec when there is no plan yet, also
  holds the page's Git object hash. If the page changes or is missing, or the
  record has no hash for it, that record is out of date. Documents that were
  approved without a page keep their records.

## What is removed

- The `patchmill-spec-explainer` skill. `patchmill skills update` deletes files
  that leave the pack.
- The `patchmill_ask_spec_explainer` tool, the `spec-explainer` label, and the
  envelope's Spec explainer fact. Patchmill does not delete the label from a
  host. A config that still names `labels.specExplainer` loads, and the value is
  ignored.
- The `## Visual explanation` section in new specs and plans. `show-me` stays in
  the pack for people who ask for it.

Old explainer and show-me pages stay in Git and still open.

## Acceptance criteria

1. The mockup's data builds a page with the same five tabs and content, and its
   diagrams have no overlapping boxes and no line behind a box.
2. Invalid data builds nothing, and the script names each problem.
3. A page built against an approved version lists the added, changed, and
   removed entries on the right tabs. A later build keeps that list.
4. An issue with a page shows Design first, and it opens in the wide viewer,
   isolated from the web app like other pages.
5. An issue whose plan branch has a newer page opens that version.
6. The approval question lists the page. In the web app it also has a button
   that opens the page.
7. The planning skill requires the page. The review brief makes a wrong or
   incomplete page a blocker. A page edit makes its review record out of date.
8. No session asks about, or is told about, a spec explainer. An old config
   loads.
9. Old explainer and show-me pages still open.

## Companion artifacts

- [Design page](2026-12-28-design-tabs-design-page.html) for this feature
- [Mockup](../mockups/2026-12-28-design-tabs.html): the #234 page, with the
  changes that planning made. It is a working prototype of the layout, diagram,
  and styles.
- [Issue view](../mockups/2026-12-28-design-tabs-issue-view.html): screenshots
  of the page in the web app, on a desktop and a phone
