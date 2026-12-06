# Load the envelope templates once Implementation Plan

> **For agentic workers:** Execute this plan inline with the `executing-plans`
> skill. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A running `patchmill` process renders envelopes from the templates
that it loaded at start, so a template update on disk cannot stop a Run attempt.

**Architecture:** `src/kernel/envelope.ts` reads the four envelope templates
into a private record when the module loads. `renderTemplate()` takes the text
from this record and does not read files. The exported functions do not change.

**Tech Stack:** TypeScript on Node 24, `node:test`.

**Spec:**
[`docs/specs/2026-12-06-issue-481-a-running-patchmill-stops-runs-with-needs-info-w-design.md`](../specs/2026-12-06-issue-481-a-running-patchmill-stops-runs-with-needs-info-w-design.md)

## Plan inputs

- The spec above, including its `## Visual explanation`.
- Issue #481.

## Global Constraints

- The four templates are `run-envelope.md`, `triage-envelope.md`,
  `selection-envelope.md`, and `retro-envelope.md` in `src/kernel/`.
- The package root lookup stays `findPackageRoot(import.meta.dirname)`.
- The exported functions of `envelope.ts` and their output do not change.
- `renderTemplate()` keeps the error `Unknown envelope placeholder: <name>`.
- No new module, export, or npm dependency.

## Review Focus

- A process with a current directory outside the package must still render. The
  existing test "templates load from the package root when cwd is outside the
  package" covers this. Keep it.
- The built package runs from `dist/src/kernel/`. The lookup walks up to the
  package root and reads `src/kernel/`. Check this with `npm run build` and the
  CLI tests in `npm test`.
- The rendered text must not change. The fixture test "the non-interactive
  envelope is unchanged" covers this.
- The new test changes the global `fs.readFileSync`. It must restore it in a
  `finally` block, so that a failure does not break later tests in the file.

---

### Task 1: Read the envelope templates once, at module load

**Files:**

- Modify: `src/kernel/envelope.ts` (`renderTemplate()`, near line 89)
- Test: `src/kernel/envelope.test.ts`

**Interfaces:**

- Consumes: nothing new.
- Produces: no new exports.

- [ ] **Step 1: Write the failing test**

Add to `src/kernel/envelope.test.ts` the test "envelopes render without reading
template files after load". Change the `node:fs` import to
`import fs, { readFileSync } from "node:fs"`. Import `mock` from `node:test` and
`syncBuiltinESMExports` from `node:module`. Add `renderSelectionEnvelope`,
`renderRetroEnvelope`, and `type RetroEnvelopeInput` to the import from
`./envelope.ts`. The test mocks the global `fs`, a private detail, because this
is the cheapest reliable proof of "no disk read after load". Do not rewrite a
real template in a test.

```ts
test("envelopes render without reading template files after load", () => {
  const realRead = fs.readFileSync;
  const read = mock.method(fs, "readFileSync", ((
    path: fs.PathOrFileDescriptor,
    ...rest: unknown[]
  ) => {
    if (String(path).endsWith("-envelope.md"))
      throw new Error(`template read after load: ${String(path)}`);
    return (realRead as (...args: unknown[]) => unknown)(path, ...rest);
  }) as typeof fs.readFileSync);
  syncBuiltinESMExports();
  try {
    assert.match(renderRunEnvelope(input), /Worktree: \/trees\/issue-9/);
    assert.ok(
      renderTriageEnvelope({
        ...input,
        labels: DEFAULT_CONFIG.labels,
      }).includes("agent-ready"),
    );
    assert.match(
      renderSelectionEnvelope({
        repository: { owner: "o", repo: "r" },
        provider: "github-gh",
        skillPath: "/skills/selection/SKILL.md",
        issues: [],
      }),
      /o\/r/,
    );
    assert.match(renderRetroEnvelope(retroInput), /retro-1/);
  } finally {
    read.mock.restore();
    syncBuiltinESMExports();
  }
});
```

`input` is the existing run input of the file; the triage call copies the
existing test "templates load from the package root when cwd is outside the
package". The file has no selection or retro input, so the test builds them.
`retroInput` is a minimal input, annotated as `RetroEnvelopeInput` so that
`mode` does not widen to `string`, built in the test: the same `repository`,
`provider`, and a `skillPath` as the selection input, `interactive: false`,
`sourceMap: ""`, `issue: { number: 9 }`, and a `scope` with
`retroId: "retro-1"`, `mode: "findings-only"`,
`end: { kind: "merged", pullRequest: 1 }`, `runIds: ["run-1"]`, and placeholder
`dir`, `findings`, and `since` strings. Check the exact `RetroEnd` and
`RetroClaimMode` members in `src/kernel/retro-record.ts`.

- [ ] **Step 2: Run the test to verify that it fails**

Run:
`node --test --test-name-pattern="without reading template files" src/kernel/envelope.test.ts`

Expected: FAIL with "template read after load".

- [ ] **Step 3: Load the templates at module load**

In `src/kernel/envelope.ts`, add a module-level constant with the text of the
four templates. Read them once with `readFileSync` from
`join(findPackageRoot(import.meta.dirname), "src", "kernel", file)`. Change
`renderTemplate(file, values)` to take the text from this constant. Keep the
placeholder replacement and the `Unknown envelope placeholder` error. Add a
one-line comment: the templates load with the code, so a running process does
not see templates from a later version.

- [ ] **Step 4: Run the envelope tests to verify that they pass**

Run: `node --test src/kernel/envelope.test.ts`

Expected: all tests PASS, including the new test, the fixture test, and the "cwd
is outside the package" test.

- [ ] **Step 5: Run the full checks**

Run: `npm run lint && npm test && npm run build`

Expected: all three pass. No npm dependency changes, so the Nix build is not
necessary.

- [ ] **Step 6: Commit**

```bash
git add src/kernel/envelope.ts src/kernel/envelope.test.ts
git commit -m "fix(kernel): load the envelope templates once, with the code"
```

## Verification

The new test proves the behavior: it fails before the change and passes after.
The existing envelope tests prove that the rendered text does not change. Lint,
the full test suite, and the build complete the checks.

## Visual explanation

The plan has one task. The diagram shows its order of steps.

```mermaid
flowchart LR
    A[Write the regression test] --> B[See it fail: template read after load]
    B --> C[Load the four templates at module load]
    C --> D[Envelope tests pass]
    D --> E[lint, test, build]
    E --> F[Commit]
```

## Planning review

### Review 1 (combined: spec and plan)

- Scope: this plan, together with the spec
  `docs/specs/2026-12-06-issue-481-a-running-patchmill-stops-runs-with-needs-info-w-design.md`.
- Reviewer: `reviewer` agent, model `claude-opus-5-5`, thinking `high`, base
  `5754c61997309b175c21679d4e21c2c1a0c917b8`.
- Reviewed body SHA-256:
  `4ca02ce20f041c78cd000b5c8f99a76fd2fe8907a7206f8ab6764a621beaf20c`.
- Spec body SHA-256 compared:
  `c5014499696ed2b4b45bad2ed8fc86bcbf5fe7d3619107afd6aad3c24e50c1a5` (final spec
  body after its corrections).
- Survey: same as the spec record. All paths, symbols, and commands exist at the
  base. The test mechanism reaches the named `readFileSync` import on Node 24.
- Findings:
  - P1 (blocker): the Step 1 mock callback failed the strict type check (TS7006,
    TS7019), and `retroInput` needed a type annotation. Accepted: the callback
    parameters are typed, the real call goes through a loose function type, and
    `retroInput` is annotated as `RetroEnvelopeInput`.
  - S3 (suggestion): merge the `fs` imports and say why the test mocks global
    `fs`. Accepted: Step 1 now does both.
  - N1 (suggestion, confirmation): give `retroInput` as code. Rejected: the
    reviewer built it from the prose on the first attempt, and it compiled.
  - N2 (suggestion, confirmation): a local `fs` in the test "parent read
    commands quote ..." hides the new module-level `fs`. Rejected: tsc and
    eslint accept it, and the shadowing is local to that test.
- Inspection limits: the reviewer ran the type check, the envelope tests,
  eslint, prettier, and the build in a scratch copy. It did not run the full
  `npm test`, the full lint, or the Nix build.
- Confirmation: a fresh scoped pass compiled and ran the corrected test. It
  fails before the change and passes after it (42 of 42). P1 and S3 are
  resolved, with no new blocker.
- Final body SHA-256:
  `b8005e795f130d7d555819a7ef8f63d5daa444a008ea4e55c9f631bd39a912c1`.
- Hash note: the reviewed hashes were computed before this record existed. The
  final hashes come from the helper with the record in place, so they include
  the blank line before the heading. The text did not change.
- Outcome: `ready`.
