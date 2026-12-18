# Public origin for `patchmill serve` Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use the sibling `executing-plans`
> skill to implement this plan inline, task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** `patchmill serve` accepts one configured public origin behind a TLS
reverse proxy, and never prints a configured board token.

**Architecture:** `src/web/request-policy.ts` parses the public origin and
extends its Host and Origin rules. `src/web/auth.ts` adds `Secure` and reports
the token source. `src/web/server.ts` passes the public origin to the policy.
The serve CLI reads the flag or the environment variable and prints the startup
line with the public origin.

**Tech Stack:** TypeScript on Node.js, `node:test`, `node:http`.

**Spec:**
[`docs/specs/2026-12-15-issue-529-patchmill-serve-support-a-public-origin-behind-a-design.md`](../specs/2026-12-15-issue-529-patchmill-serve-support-a-public-origin-behind-a-design.md)

**Inputs:** the spec above, its `## Visual explanation` (Mermaid request flow
and startup-line table), and the `Public origin` entry in `GLOSSARY.md`. The
spec has no mockup and no spec explainer.

**Execution:** inline, with the sibling `executing-plans` skill.

## Global Constraints

- Flag `--public-origin URL`. Environment variable
  `PATCHMILL_SERVE_PUBLIC_ORIGIN`. The flag wins. An empty environment value
  counts as not set.
- Validation error, exact text:
  `<name> must be an http or https origin such as https://board.example, with no path, query, fragment or user info.`
  `<name>` is `--public-origin` or `PATCHMILL_SERVE_PUBLIC_ORIGIN`.
- Default ports: 443 for `https`, 80 for `http`.
- Cookie with an `https` public origin, exact text:
  `patchmill_serve=<token>; HttpOnly; Secure; SameSite=Strict; Path=/`. Without
  one, the cookie stays as now.
- Configured-token startup lines, exact text: `Patchmill board: <origin>/` and
  `Use the token from PATCHMILL_SERVE_TOKEN to log in: <origin>/?token=<token>`
  (`<token>` is literal text). `--sample` uses the label
  `Patchmill sample data:`.
- Never trust `X-Forwarded-*` or `Forwarded` headers.
- A request `Origin` header must be pathless. Only the setting accepts one
  trailing `/`.
- The public origin is checked before the bound addresses for `Host`.
- Without a public origin, the existing request-policy and server-security tests
  pass unchanged.
- The implementation pull request closes both #529 and #528.

## Review Focus

- A `Host` with the wrong port for the scheme, for example `board.example:80`
  for an `https` origin, when that authority is not bound: refuse with 421. Test
  in Task 1.
- `Origin: http://board.example:443` with `Host: board.example` for an `https`
  origin, when `board.example:443` is public only: refuse with 403. The bound
  `http://` rule applies only to an authority in the bound set. Test in Task 1.
- Mixed case and an explicit default port in the setting, for example
  `HTTPS://Board.Example:443/`: same result as `https://board.example`. Test in
  Task 1.
- A bad `PATCHMILL_SERVE_PUBLIC_ORIGIN` value: startup fails before the server
  or control plane starts. Test in Task 3.
- A configured token: no output line on stdout or stderr contains the token
  value. Test in Task 3.

---

### Task 1: Public origin in the request policy

**Files:**

- Modify: `src/web/request-policy.ts`
- Test: `src/web/request-policy.test.ts`

**Interfaces:**

- Produces:
  - `export type PublicOrigin = { origin: string; scheme: "http" | "https"; authority: string }`
  - `export function parsePublicOrigin(value: string, name: string): PublicOrigin`
  - `Binding.publicOrigin?: PublicOrigin`

- [ ] **Step 1: Write the failing tests**

Add to `src/web/request-policy.test.ts`:

- `parsePublicOrigin accepts only an http or https origin`:
  - `parsePublicOrigin("https://board.example", "--public-origin")` deep-equals
    `{ origin: "https://board.example", scheme: "https", authority: "board.example:443" }`.
  - `"https://board.example/"` and `"HTTPS://Board.Example:443/"` give the same
    result.
  - `"http://board.example:8080"` gives
    `{ origin: "http://board.example:8080", scheme: "http", authority: "board.example:8080" }`.
  - `"https://[::1]:8443"` gives the authority `"[::1]:8443"`.
  - Each of `"ftp://board.example"`, `"https://board.example/path"`,
    `"https://board.example?x"`, `"https://board.example#x"`,
    `"https://user@board.example"`, `"board.example"`, `""` and
    `"https://board.example:0"` throws the Global Constraints error with
    `--public-origin` as the name.
- `a public origin adds one exact authority`: a policy for the existing
  `binding` with
  `publicOrigin: parsePublicOrigin("https://board.example", "x")`:
  - `Host: board.example`, `Host: board.example:443` and `Host: BOARD.example`
    give `"board.example:443"`.
  - `board.example:80`, `board.example:8443`, `evil.example`,
    `board.example.evil` give `null`.
  - `127.0.0.1:4280` and `localhost:4280` still give their bound authority.
  - With `http://board.example`, both `board.example` and `board.example:80`
    give `"board.example:80"`.
  - Overlap: a policy with `host: "board.example"`, `address: "127.0.0.1"`,
    `port: 80` and the `https://board.example` public origin.
    `Host: board.example` and `board.example:443` give `"board.example:443"`.
    `board.example:80` gives `"board.example:80"` (bound). With
    `Host: board.example:80`, `Origin: http://board.example` passes (bound
    rule).
  - Identical authority: a policy with `host: "127.0.0.1"`,
    `address: "127.0.0.1"`, `port: 4280` and the public origin
    `https://127.0.0.1:4280`. `Host: 127.0.0.1:4280` gives `"127.0.0.1:4280"`.
    With that authority, `Origin: https://127.0.0.1:4280` passes (public rule)
    and `Origin: http://127.0.0.1:4280` passes. Only the bound rule can admit
    the `http` case, so this proves that the bound rule still applies when the
    two authorities are the same. `Origin: https://evil.example` fails.
- `a public origin is accepted for unsafe methods`, same policy, `POST`:
  - `Origin: https://board.example` passes with the authority
    `board.example:443` and with `127.0.0.1:4280`.
  - `Origin: https://board.example:443` passes.
  - `http://board.example`, `http://board.example:443`,
    `https://board.example:8443`, `https://board.example/`,
    `https://evil.example` and `null` fail with the authority
    `board.example:443`.
  - `Origin: http://127.0.0.1:4280` still passes with `127.0.0.1:4280`.

- [ ] **Step 2: Run the tests and see them fail**

Run: `node --test src/web/request-policy.test.ts` Expected: FAIL,
`parsePublicOrigin` is not exported.

- [ ] **Step 3: Implement in `src/web/request-policy.ts`**

- Give the private `authority(value: string, defaultPort = 80)` its default-port
  parameter. Take an explicit port from the raw value (the text after the last
  `:` outside the IPv6 brackets), because `new URL` drops an explicit `:80`. Use
  `defaultPort` only when the raw value has no port.
- `parsePublicOrigin`: match the raw value with
  `/^(https?):\/\/([^/?#@]+)\/?$/i`, then canonicalize the host part with
  `authority(host, defaultPort)`. Throw the error when either fails. Build
  `origin` from the lowercased scheme and the canonical authority, without the
  port when it is the default port.
- `createRequestPolicy`: follow the spec's `authority` steps, with the public
  origin first, and its `originAllowed` steps. The bound `http://` Origin rule
  applies only when `allowed` has the request's authority. Parse an `Origin`
  value with the pathless regex `/^(https?):\/\/([^/?#@]+)$/i` and
  `authority()`, and compare its scheme and authority with the public origin.

- [ ] **Step 4: Run the tests and see them pass**

Run: `node --test src/web/request-policy.test.ts` Expected: PASS, including the
existing tests without changes.

- [ ] **Step 5: Commit**

```bash
git add src/web/request-policy.ts src/web/request-policy.test.ts
git commit -m "feat(web): accept a configured public origin in the request policy"
```

### Task 2: Secure cookie, token source and server binding

**Files:**

- Modify: `src/web/auth.ts`, `src/web/server.ts`
- Test: `src/web/auth.test.ts`, `src/web/server-security.test.ts`

**Interfaces:**

- Consumes: `PublicOrigin`, `parsePublicOrigin` (Task 1).
- Produces:
  - `createServeAuth(environmentToken?: string, options?: { secureCookie?: boolean }): ServeAuth`
  - `ServeAuth.configured: boolean`
  - `ServeOptions.publicOrigin?: PublicOrigin`, passed in the `Binding`.
    `Serving` does not change: `origin` and `url` stay the bound address,
    because `test-support/web-fixture.ts` and `scripts/` connect to them.

- [ ] **Step 1: Write the failing tests**

- `auth.test.ts`, `the Secure cookie and the token source follow the options`:
  `createServeAuth("t", { secureCookie: true }).exchange("GET", "/?token=t")`
  has the Global Constraints `Secure` cookie. Without the option, the cookie has
  no `Secure`. `createServeAuth("t").configured` is `true`.
  `createServeAuth().configured` is `false`.
- `server-security.test.ts`,
  `a public origin reaches token auth through the proxy host`:
  `startWebFixture(t, { publicOrigin: parsePublicOrigin("https://board.example", "x"), auth: createServeAuth("test-token", { secureCookie: true }) })`.
  `GET /` with `Host: board.example` gives 401. `Host: board.example:443`
  gives 401. `Host: board.example:80` gives 421. `POST /api/board` with the
  cookie, `Host: board.example` and `Origin: https://board.example` gives 405
  with `Allow: GET, HEAD`. The same `POST` with `Origin: https://evil.example`
  gives 403. `serving.origin` is still the bound `http://127.0.0.1:<port>`. A
  fixture without the option answers `Host: board.example` with 421.

- [ ] **Step 2: Run the tests and see them fail**

Run: `node --test src/web/auth.test.ts src/web/server-security.test.ts`
Expected: FAIL, no `Secure` attribute and 421 for the public host.

- [ ] **Step 3: Implement**

- `src/web/auth.ts`: add the option and `configured`. Insert the `Secure`
  attribute after `HttpOnly` when `secureCookie` is true.
- `src/web/server.ts`: add `publicOrigin` to `ServeOptions` and pass it in the
  `Binding`. Add a doc comment: a caller with an `https` public origin must
  create its `ServeAuth` with `secureCookie: true`.

- [ ] **Step 4: Run the tests and see them pass**

Run: `node --test src/web/auth.test.ts src/web/server-security.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/web/auth.ts src/web/auth.test.ts src/web/server.ts src/web/server-security.test.ts
git commit -m "feat(web): serve the board at a public origin with a Secure cookie"
```

### Task 3: Serve CLI, startup line and documentation

**Files:**

- Modify: `src/cli/commands/serve/args.ts`, `src/cli/commands/serve/main.ts`,
  `README.md`
- Test: `src/cli/commands/serve/args.test.ts`,
  `src/cli/commands/serve/main.test.ts`,
  `src/cli/commands/serve/main-modes.test.ts`
- Modify: `scripts/smoke-serve.mjs` (delete `PATCHMILL_SERVE_PUBLIC_ORIGIN` from
  the child environment, next to `PATCHMILL_SERVE_TOKEN`, so an inherited
  setting cannot change the smoke run)

**Interfaces:**

- Consumes: `parsePublicOrigin` (Task 1), `createServeAuth` options,
  `ServeAuth.configured`, `ServeOptions.publicOrigin` (Task 2).
- Produces: `ServeFlags.publicOrigin?: PublicOrigin`.

- [ ] **Step 1: Write the failing tests**

- `args.test.ts`, `serve parses --public-origin`:
  `parseServeArgs(["--public-origin", "https://board.example"]).publicOrigin`
  deep-equals `parsePublicOrigin("https://board.example", "--public-origin")`.
  `["--public-origin", "https://board.example/x"]` throws the Global Constraints
  error. A repeated `--public-origin` throws the usage error.
- `main.test.ts`, with a fake `startServer` that records its options and returns
  the bound `origin` `http://127.0.0.1:4280` and its `url`:
  - `a configured token never appears in the output`: env
    `{ PATCHMILL_SERVE_TOKEN: "secret token+529" }`. Run it twice: with
    `--public-origin https://board.example` (`<origin>` is
    `https://board.example`) and without it (`<origin>` is
    `http://127.0.0.1:4280`). In both runs, no stdout or stderr line contains
    `secret`, `529` or the URL-encoded token, and stdout is exactly
    `Patchmill board: <origin>/` and
    `Use the token from PATCHMILL_SERVE_TOKEN to log in: <origin>/?token=<token>`.
  - `a generated token prints a working link`: env `{}`. Run it twice, with and
    without `--public-origin https://board.example`, with the same `<origin>`
    values. The board line starts with `Patchmill board: <origin>/?token=`. Pass
    the path and query of the printed URL to `options.auth.exchange("GET", ...)`
    on the recorded auth. The result kind is `redirect`.
  - `the public origin flag wins over the environment`: flag
    `https://flag.example`, env
    `PATCHMILL_SERVE_PUBLIC_ORIGIN=https://env.example`. The recorded
    `publicOrigin.origin` is `"https://flag.example"`, and the auth cookie from
    `options.auth.exchange` has `Secure`.
  - `the environment public origin is used and validated`: env
    `https://env.example` is passed to the server. Env `https://env.example/x`
    returns 1 and prints the error with the name
    `PATCHMILL_SERVE_PUBLIC_ORIGIN`. `startServer`, `createSource` and
    `startControlPlane` are not called.
- `main-modes.test.ts`:
  - The existing tests use `env: {}` and assert the literal line
    `Patchmill board: http://127.0.0.1:4280/?token=test`. `main` now builds the
    link from the real generated token, so change those assertions: keep the
    exact API line `Patchmill control-plane API: http://127.0.0.1:4281`, assert
    that the board line starts with
    `Patchmill board: http://127.0.0.1:4280/?token=`, and assert that its query
    gives `redirect` from the captured
    `serverOptions.auth.exchange("GET", ...)`.
  - New: in control-plane mode, with the existing control-plane fixture, env
    `PATCHMILL_SERVE_PUBLIC_ORIGIN=https://env.example/x` returns 1 and does not
    call `startControlPlane` or `startServer`.
  - An `http` public origin gives a cookie without `Secure`.

- [ ] **Step 2: Run the tests and see them fail**

Run:
`node --test src/cli/commands/serve/args.test.ts src/cli/commands/serve/main.test.ts`
Expected: FAIL, unknown flag `--public-origin`.

- [ ] **Step 3: Implement**

- `args.ts`: add `--public-origin` to `FLAGS` (not to `CONTROL_PLANE_FLAGS`) and
  to `USAGE`, and parse it with `parsePublicOrigin`. In `args.test.ts`, narrow
  the `ServeFlags | "help"` result before you read `.publicOrigin`, so that
  `npm run check:types` passes.
- `main.ts`: resolve the public origin directly after `parseServeArgs` and
  before config and data loading. Pass the `secureCookie` option to
  `createServeAuth`, and `publicOrigin` to `startServer`. The board origin is
  `publicOrigin?.origin ?? serving.origin`. Print the startup lines from Global
  Constraints, with `encodeURIComponent(auth.token)` for a generated token.
  Change the help sentence `Open the printed token link.` to
  `Open the printed link. With PATCHMILL_SERVE_TOKEN, add ?token=<token> to it.`
  Add `[--public-origin URL]` to both `HELP` usage lines and one help sentence
  about the public origin and its environment variable.
- `README.md`, `patchmill serve` section: explain the public origin and the
  environment variable, the accepted Host and Origin, the `Secure` cookie, that
  forwarding headers are not trusted, and the new startup line. Say that a
  deployment that already logged its token should rotate it. Say that a token
  with characters such as spaces, `+` or `&` must be URL-encoded in the log-in
  link. Add `[--public-origin URL]` to the command table row.

- [ ] **Step 4: Run the tests and see them pass**

Run:
`node --test src/cli/commands/serve/args.test.ts src/cli/commands/serve/main.test.ts`
Expected: PASS.

- [ ] **Step 5: Run the repository checks**

Run: `npm run lint && npm test` Expected: both exit 0.

Run: `npm run test:web` Expected: exit 0. The browser checks log in with
`Serving.url`, which keeps the token. If no Chromium is installed, record that
the checks did not run.

- [ ] **Step 6: Commit**

```bash
git add src/cli/commands/serve/args.ts src/cli/commands/serve/args.test.ts src/cli/commands/serve/main.ts src/cli/commands/serve/main.test.ts src/cli/commands/serve/main-modes.test.ts scripts/smoke-serve.mjs README.md
git commit -m "feat(cli): add --public-origin to serve and stop printing a configured token"
```

The pull request body contains `Closes #529` and `Closes #528`.

## Verification choice

The Testing Value Gate keeps tests for parsing, the security boundary (Host and
Origin), the cookie attribute and token leakage. README, help text and glossary
changes get no tests. `npm run lint` checks their format.

## Visual explanation

Task order and ownership. Each task depends on the one before it.

```mermaid
flowchart LR
    T1["Task 1<br/>request-policy.ts<br/>PublicOrigin, Host and Origin rules"] --> T2["Task 2<br/>auth.ts and server.ts<br/>Secure cookie, configured, Serving.origin"]
    T2 --> T3["Task 3<br/>args.ts, main.ts, README<br/>flag, env, startup line"]
```

## Planning review

Reviewer for every pass: canonical `reviewer` agent, model
`openai-codex/gpt-6.2-sol`, thinking `xhigh`, configured (user override in
`.patchmill/pi-agent/settings.json`), not passed. Base revision
`b00946fc17d35a5da2de2f076f53a72e6a26c5f0`. Scope of every pass: combined, the
specification and the implementation plan together, with the `GLOSSARY.md` entry
as a companion.

### Review 1 (boundary check), pass 1

Body hashes of the first drafts were not recorded. Survey: the request policy,
the auth module and the server stay separate; the change extends
`request-policy.ts` with no new adapter. Findings:

- S-1, blocker, accepted: a bare `Host` on a public host name that is also bound
  gave a different result from the explicit default port. The spec now checks
  the public authority first.
- S-2, blocker, accepted: the `Origin` check reused the setting syntax and
  accepted a trailing `/`. The `Origin` check is now pathless.
- P-1, blocker, accepted: a public `Serving.origin` would break the test
  fixture. `Serving` stays bound; `main` prints the public origin.
- P-2, blocker, accepted: startup tests did not prove the printed link. The
  tests now check exact lines and log in with the printed query.
- S-3, S-4, P-3, suggestions, accepted: URL-encoding note and help text,
  `secureCookie` caller obligation, raw explicit-port parsing and type
  narrowing.

### Review 1, confirmation

S-1, S-2, P-1, S-3, S-4 and P-3 resolved. P-2 not resolved for the bound
variant. New blocker N-1: the Review Focus contradicted the bound-overlap rule.
Outcome: `blocked`. The planner edited the plan. The maintainer asked for a new
review.

### Review 2 (maintainer request), pass 1

Survey: as above; the control-plane API line has no credentials
(`src/control-plane/api-server.ts:310-314`). The earlier fixes hold. Findings:

- P-1, blocker, accepted: `main-modes.test.ts` asserts a fake `?token=test`
  link. Task 3 now changes those assertions; the spec Proof says so.
- P-2, blocker, accepted: the identical-authority test could not prove the bound
  rule. It now uses an `https` public origin on the same `http` binding.
- S-1, suggestion, accepted: port examples qualified; `Secure` limit on direct
  non-loopback HTTP log-in stated.
- S-2, suggestion, accepted: callers pass only `parsePublicOrigin` values.
- P-3, suggestion, accepted: bad environment value tested in control-plane mode.
- P-4, suggestion, accepted: `scripts/smoke-serve.mjs` clears
  `PATCHMILL_SERVE_PUBLIC_ORIGIN`.

Inspection limits: static review; focused baseline tests, type check and
Markdown checks ran; no TLS proxy or browser rendering.

### Review 2, confirmation

All six corrections resolved. No new blocker.

- Final specification body SHA-256:
  `4e82c172f5b7ad65aebce88928ac3c926809dbbdb0118dccaa217c31c9ac2e6b`
- Final plan body SHA-256:
  `9f6fd94a44516a1f6ef6f96c6557ff700418e7d2161697ba8d1da22c6eb6d294`
- Specification compared with the plan: SHA-256
  `4e82c172f5b7ad65aebce88928ac3c926809dbbdb0118dccaa217c31c9ac2e6b`
- Outcome: `ready`
