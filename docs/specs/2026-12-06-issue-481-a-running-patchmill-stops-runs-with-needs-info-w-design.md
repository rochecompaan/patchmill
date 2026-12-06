# Load the envelope templates once, with the code that fills them

Issue: [#481](https://github.com/rochecompaan/patchmill/issues/481)

## Intent

A `patchmill` process that runs for a long time can stop a run when an update
adds a placeholder to an envelope template. The kernel then marks the issue
Needs Info and posts the internal error as its comment. The maintainer must then
restart `patchmill` and remove the label by hand.

After this change, a running process always uses the envelope templates that it
loaded at start, together with the code that fills them. An update to the
templates on disk has no effect on a running process. The new templates apply
after the next start, together with the new code.

## Current behavior

- `renderTemplate()` in `src/kernel/envelope.ts` reads the template file from
  `src/kernel/` under the package root each time that it renders an envelope. It
  calls
  `readFileSync(join(findPackageRoot(import.meta.dirname), "src", "kernel", file))`.
- Four templates use this function: `run-envelope.md` (`renderRunEnvelope()`),
  `triage-envelope.md` (`renderTriageEnvelope()`), `selection-envelope.md`
  (`renderSelectionEnvelope()`), and `retro-envelope.md`
  (`renderRetroEnvelope()`).
- `renderTemplate()` replaces each `{{name}}` token with a value from the
  caller. If the caller has no value for a token, it throws
  `Unknown envelope placeholder: <name>`.
- Node loads the code of `envelope.ts` once, when the process starts.
  `bin/patchmill.ts` imports `src/cli/main.ts`, and the kernel modules come in
  through static imports. Thus the code that supplies the values is from the
  start of the process, but the template is from the disk at the time of the
  session.
- When `patchmill` runs from a checkout or a linked package, a `git pull` or a
  merge changes the templates under a running process. In Run attempt
  `20261205-072104-d01a` of #468, the process started before #469. #469 added
  `{{handoff}}` to `run-envelope.md`. The process read the new template, did not
  know `handoff`, and threw. The Run attempt stopped after 12 seconds with Needs
  Info and the summary "Unknown envelope placeholder: handoff".
- A Nix store package cannot change under a running process, so it does not have
  this problem. The problem occurs for a checkout, `npm link`, or a local devenv
  input.

## Decision

Load the four envelope templates once, when `envelope.ts` loads. This is the
first option of the issue. The code and the templates then always come from the
same version of Patchmill.

The second option of the issue (stop with a "restart patchmill" message) is not
necessary after this change. A process can no longer see a template that its
code does not know. An unknown placeholder is then only a programming error in
one version of Patchmill. Tests find such an error, because each template
renders in a test: the run and triage envelopes in
`src/kernel/envelope.test.ts`, the selection envelope in
`src/kernel/issue-ranking.test.ts`, and the retro envelope in
`src/kernel/retro-session.test.ts`. The new test below also renders all four.

### Behavior after the change

- At module load, `envelope.ts` reads `run-envelope.md`, `triage-envelope.md`,
  `selection-envelope.md`, and `retro-envelope.md` from `src/kernel/` under the
  package root. It keeps their text in memory.
- `renderTemplate()` uses the text in memory. It does not read files.
- The package root lookup does not change.
  `findPackageRoot(import.meta.dirname)` works from `src/kernel/` and from
  `dist/src/kernel/`. The templates stay in `src/kernel/`, and the `files` list
  of `package.json` already includes `src`.
- The process does not depend on its current directory. The existing test
  "templates load from the package root when cwd is outside the package" stays.
- `renderTemplate()` keeps the `Unknown envelope placeholder` error for a
  programming error.
- If a template file is missing, the import of `envelope.ts` fails at process
  start, before Patchmill claims an issue. This applies to each command whose
  imports reach `envelope.ts`, not only to runs. A missing template means a
  broken package, so this is correct. Today the same problem stops a Run attempt
  in the middle of its work.

### Interface

The exported functions of `envelope.ts` do not change: `renderRunEnvelope`,
`renderTriageEnvelope`, `renderSelectionEnvelope`, `renderRetroEnvelope`,
`renderIssue`, and the two marker constants. The callers in
`interactive-loop.ts`, `triage.ts`, `issue-ranking.ts`, and `retro-session.ts`
do not change. The template cache is a private detail of `envelope.ts`. No new
module or seam is necessary.

## Non-goals

- Other files that Patchmill reads at run time from the package do not change.
  Examples are the Web UI assets under `web/` and the bundled skill packs. They
  do not pair with placeholder code in the kernel, so they cannot cause this
  error.
- No change to how the kernel handles other internal errors of a Run attempt.
- No reload of the templates while the process runs.

## Domain and architecture

This change does not define or change architecture. It changes when one private
function reads four files. No module, interface, or seam changes, so domain
modeling and codebase design do not apply. The terms Run attempt and Needs Info
keep their meaning in `GLOSSARY.md`. "Envelope" is not a glossary term, and this
change does not make it one. No glossary entry or ADR changes.

## Frontend design

Frontend design does not apply. The change is in the kernel and has no visible
UI.

## Testing

Add one regression test to `src/kernel/envelope.test.ts`:

- "envelopes render without reading template files after load". The test
  replaces `fs.readFileSync` with `mock.method` from `node:test`. The mock
  throws for each path that ends in `-envelope.md` and passes other paths to the
  real function. The test then calls `syncBuiltinESMExports()` from
  `node:module`, so that the named `readFileSync` import of `envelope.ts` uses
  the mock. It renders all four envelopes and expects no error. In a `finally`
  block, it restores the mock and calls `syncBuiltinESMExports()` again.

Today this test fails, because each render reads its template. A probe of this
mechanism on Node 24 confirmed that the mock reaches the named import of
`envelope.ts`.

The existing envelope tests prove that the templates in memory render the same
text as before. They include the fixture comparison "the non-interactive
envelope is unchanged" and the test "templates load from the package root when
cwd is outside the package".

## Verification

- `npm test` passes, including the new test.
- `npm run lint` passes.
- `npm run build` passes. No npm dependency changes, so the Nix build is not
  necessary.

## Visual explanation

The diagram shows where the template text comes from before and after the
change.

```mermaid
sequenceDiagram
    participant Disk as src/kernel/*.md
    participant Env as envelope.ts
    participant Kernel as Run attempt
    Note over Disk,Env: Today
    Env->>Env: load code (process start)
    Disk-->>Disk: update adds {{handoff}}
    Kernel->>Env: renderRunEnvelope()
    Env->>Disk: readFileSync(run-envelope.md)
    Disk-->>Env: new template
    Env-->>Kernel: throws "Unknown envelope placeholder"
    Note over Disk,Env: After the change
    Env->>Disk: read the four templates (process start)
    Disk-->>Env: templates of this version
    Disk-->>Disk: update adds {{handoff}}
    Kernel->>Env: renderRunEnvelope()
    Env-->>Kernel: envelope from the templates in memory
```

```diff
-function renderTemplate(file, values)
-  root = findPackageRoot(import.meta.dirname)
-  template = readFileSync(root/src/kernel/file)
+TEMPLATES = read each envelope template once, at module load
+
+function renderTemplate(file, values)
+  template = TEMPLATES[file]
   replace each {{name}} with values[name], or throw for an unknown name
```

## Planning review

### Review 1 (combined: spec and plan)

- Scope: this spec, together with the plan
  `docs/plans/2026-12-06-issue-481-a-running-patchmill-stops-runs-with-needs-info-w-plan.md`.
- Reviewer: `reviewer` agent, model `claude-opus-5-5`, thinking `high`, base
  `5754c61997309b175c21679d4e21c2c1a0c917b8`.
- Reviewed body SHA-256:
  `191661251b055761a843a35eaf9b2244a729bb71ca21adf5f783ee1fdc1febdd`.
- Survey: `renderTemplate()` in `src/kernel/envelope.ts` is the only runtime
  reader of the four templates. The kernel imports `envelope.ts` statically, and
  `bin/patchmill.ts` imports `src/cli/main.ts` once. The reviewer confirmed in a
  scratch copy that the proposed test fails before the change and passes after
  it, and that the build renders from `dist/` with cwd `/`.
- Findings:
  - S1 (suggestion): "envelope" is not a glossary term. Accepted: the Domain and
    architecture section now says so.
  - S2 (suggestion): a missing template fails each command whose imports reach
    `envelope.ts`. Accepted: the Behavior section now says so.
- Inspection limits: the reviewer did not read the log of Run attempt
  `20261205-072104-d01a`. It did not run the full `npm test`, the full lint, or
  the Nix build.
- Confirmation: a fresh scoped pass confirmed S1 and S2 as resolved, with no new
  blocker.
- Final body SHA-256:
  `c5014499696ed2b4b45bad2ed8fc86bcbf5fe7d3619107afd6aad3c24e50c1a5`.
- Hash note: the reviewed hashes were computed before this record existed. The
  final hashes come from the helper with the record in place, so they include
  the blank line before the heading. The text did not change.
- Outcome: `ready`.
