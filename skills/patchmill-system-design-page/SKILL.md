---
name: patchmill-system-design-page
description:
  Use when Planning makes or updates the system design page of an issue, a guide
  that helps a developer to read the spec, the plan, and the code
---

# System design page

This page is a guide to the system design. A developer opens it in a browser,
and it helps them to read the spec, the plan, and the code. Show what the issue
changes, and nothing else. Never put a fact on the page that the spec or plan
does not support.

## Steps

1. Write the data as JSON in a scratch file outside the repository. Read
   `references/example.json` first: it is a complete page.
2. Build the page beside the spec. `X-design.md` gives
   `X-system-design-page.html`:
   `node <skill-dir>/scripts/system-design-page.mjs build <data.json> <page.html>`
3. Fix each problem that the script names, and build again. Do not edit the HTML
   by hand.
4. Commit the page. Do not commit the data file: the page contains it.

An older page can have the name `X-design-page.html`. Keep that name when you
update it, and do not make a second page. To change a page, print its data with
`system-design-page.mjs data <page.html>`, edit that, and build again.

If the system design was already approved with a page, add `--approved <file>`
to the first build after the approval. Leave it out for the first page of an
approved spec. The file is the page as it was approved, for example from
`git show <approved-commit>:<page>`. Later builds remember it. Use it again only
after a new approval.

## The tabs

If a tab has nothing to show, give its reason in `none`, for example
`"No domain terms or events change."` Do not fill a tab for its own sake.

- **System design** (`system`): the classes and modules that change, with each
  method that is new, changed, or removed. Each row is one whole member. When a
  signature is too long, shorten its parameters or types with `…`, and say in
  `note` what the change is. Never split it over rows. Every member of a new box
  is `new`, and every member of a removed box is `removed`. For a changed
  signature, put the old one in `before`. If only the behaviour changes, use the
  state `same` and a `note`. Label a link only when one or two words help. Add
  an unchanged box only when a change connects to it. Put callers in the left
  column.
- **Domain model** (`domain`): terms and events from the project's glossary, not
  code names. Use boxes when relationships or contents change. Use `terms` when
  only meanings change.
- **Business rules** (`rules`): what a user or operator would notice, today and
  proposed. Include failures. `same` lists what a reader might fear has changed.
  `gaps` lists the limits that the reader accepts by approving.
- **Files** (`files`): every product file, new, changed, or removed. Sum up
  tests, fixtures, and generated files in `otherFiles`, with counts.
- **Decisions** (`decisions`): the choices that a developer could disagree with.
  Name the rejected option and the real reason.

## Rules

- Use plain words. Write for a developer who has not seen the issue.
- `summary` says what changes and why. `say` says what the diagram shows.
- `base` is the commit that "Today" describes. Check today's behaviour and
  signatures in the code at that commit.
- The script has limits. When a system design does not fit, group related
  modules in one box and sum up files. Do not leave out a material change.
- When the plan changes a signature, file, rule, or decision, update the page in
  the same session.
