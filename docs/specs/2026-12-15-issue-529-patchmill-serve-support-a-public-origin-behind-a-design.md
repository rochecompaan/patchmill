# Serve the board behind a TLS reverse proxy

Issue: [#529](https://github.com/rochecompaan/patchmill/issues/529). This change
also delivers [#528](https://github.com/rochecompaan/patchmill/issues/528) (the
board token in the startup log), by the maintainer's decision.

## Intent

A team runs `patchmill serve` as a service, for example in a Kubernetes pod. A
reverse proxy such as Traefik terminates TLS for a host name, for example
`https://croprun.patchmill.compaan`, and sends plain HTTP to the pod on
`0.0.0.0:4280`. Today the board refuses these requests. The board must accept
one public origin that the operator names explicitly, and nothing more.

The same service writes its stdout to a central log store. Today the startup
line puts the board token in that log. A token that the operator configured must
not appear in the log.

## Current behavior

- `createRequestPolicy` (`src/web/request-policy.ts`) accepts a `Host` header
  only for the bound addresses on the bound port: the interface IPs,
  `localhost`, `127.0.0.1` and `::1` for a wildcard listener, else the bound
  host and address. `createRequestHandler` (`src/web/request.ts:60-63`) sends
  **421** for any other `Host`.
- For a method other than `GET` and `HEAD`, `originAllowed` accepts only
  `Origin: http://<the request's authority>`. It refuses every `https://`
  origin, so it refuses browser `POST`s through a TLS proxy (**403**).
- The private `authority()` parser always uses port 80 when a `Host` value has
  no port.
- `createServeAuth` (`src/web/auth.ts`) builds the cookie
  `patchmill_serve=<token>; HttpOnly; SameSite=Strict; Path=/`. It has no
  `Secure` attribute.
- `startServeServer` (`src/web/server.ts`) returns `origin`, the bound `http://`
  origin, and `url`, that origin plus `/?token=<token>`. `main`
  (`src/cli/commands/serve/main.ts`) prints `Patchmill board: <url>`. This line
  contains the token in clear text, also when the token came from
  `PATCHMILL_SERVE_TOKEN`.
- The control-plane API line (`Patchmill control-plane API: <url>`) contains no
  credentials (`src/control-plane/api-server.ts:313`).

## Goals

- `--public-origin URL` and the environment variable
  `PATCHMILL_SERVE_PUBLIC_ORIGIN` set one **public origin**. If both are set,
  the flag wins.
- Startup refuses a public origin that is not an `http` or `https` origin, or
  that has a path, query, fragment or user info.
- With a public origin, the board accepts a `Host` header that names the
  origin's host and port. A `Host` without a port uses the scheme's default
  port: 443 for `https`, 80 for `http`.
- For methods other than `GET` and `HEAD`, the board also accepts an `Origin`
  header that is equal to the public origin (scheme, host and port).
- The session cookie has `Secure` only when the public origin is `https`.
- The startup line shows the public origin instead of the bound address.
- The startup line shows the token only when the server generated it. When the
  token came from `PATCHMILL_SERVE_TOKEN`, the line has no part of the token.
  This rule applies to every start, with or without a public origin.
- Without a public origin, all request checks stay as they are now.

## Non-goals

- The control-plane API (`--api-host`, `--api-port`) gets no public origin.
- No sub-path hosting. The board uses absolute paths such as `/` and `/api/`.
- No list of public origins. One origin is sufficient for one proxy.
- No change to the network warning. The hop from the proxy to the server is
  still plain HTTP, so the warning stays true.

## Anti-goals

- Do not trust `X-Forwarded-Host`, `X-Forwarded-Proto`, `Forwarded` or a similar
  header. Only the explicit setting extends the accepted hosts. This keeps the
  DNS-rebinding protection.
- Do not accept a host name or origin that only resembles the public origin: a
  suffix, another port, or another scheme.
- Do not print a configured token in any form, including a partial or redacted
  token value.

## Approaches

The maintainer chose these in the planning conversation.

**Setting name.** Other tools use `root_url` (Grafana, Forgejo), `external_url`
(GitLab, Prometheus) or `ORIGIN` (SvelteKit). The `*_url` names usually allow a
path prefix, and Patchmill does not support one. "Origin" is the exact term for
scheme, host and port. "Public" separates it from `--host` and `--port`. Chosen:
`--public-origin` and `PATCHMILL_SERVE_PUBLIC_ORIGIN`.

**Token in the startup line.** Three options were compared:

- A: require `PATCHMILL_SERVE_TOKEN` with a public origin, and never print the
  token with the public origin.
- B: print the token only when the server generated it, for every start. This is
  the first option of #528.
- C: change only the printed address here, and leave the token to #528.

Chosen: B. It needs no extra rule for the operator. A configured token is
already known to the operator. A generated token is otherwise lost. A Kubernetes
deployment needs both fixes together, so this pull request also closes #528.

**Origin check against the request's host.** The board could accept the public
`Origin` only when the `Host` is the public authority. That gives little extra
protection, because the public origin is trusted anyway. It also breaks a proxy
that rewrites `Host` to the pod address. Chosen: accept the public `Origin` for
every accepted `Host`.

## Design

### Public origin value

`src/web/request-policy.ts` owns host and origin rules, so it also owns the
public origin. It exports:

```ts
export type PublicOrigin = {
  /** Serialized origin, for example "https://board.example". */
  origin: string;
  /** "http" or "https". */
  scheme: "http" | "https";
  /** Canonical authority with an explicit port, for example "board.example:443". */
  authority: string;
};
export function parsePublicOrigin(value: string, name: string): PublicOrigin;
```

`parsePublicOrigin` throws an `Error` with this message when the value is not
valid. `name` is `--public-origin` or `PATCHMILL_SERVE_PUBLIC_ORIGIN`:

`<name> must be an http or https origin such as https://board.example, with no path, query, fragment or user info.`

A valid value:

- starts with `http://` or `https://` (case-insensitive);
- has a host that the existing `authority()` parser accepts: a DNS name, an IPv4
  address, or an IPv6 address in brackets, with an optional port from 1 to
  65535;
- has no `@`, no `?` and no `#`;
- has no path, except one trailing `/`.

Host names are lowercased. A port that is equal to the scheme's default port is
removed from `origin` and kept in `authority`. For example,
`HTTPS://Board.Example:443/` gives the origin `https://board.example` and the
authority `board.example:443`.

The trailing `/` is a convenience for the setting only. A request `Origin`
header is a serialized origin and never has a path, so the `Origin` check does
not accept a trailing `/` (see step 2 below).

### Request policy

`Binding` gets an optional field `publicOrigin?: PublicOrigin`.
`createRequestPolicy` keeps its interface (`authority`, `originAllowed`).

The private `authority(value)` parser gets a default-port parameter. It keeps
port 80 as the default for the bound addresses. It must read an explicit port
from the raw value. `new URL("http://" + value)` removes an explicit `:80`, so
the URL port alone cannot tell `board.example:80` from `board.example`. With the
default port 443, `board.example:80` must give `board.example:80`, not
`board.example:443`.

`authority(rawHeaders)`:

1. The rules for one `Host` header and its syntax stay the same.
2. If there is a public origin and the value, with the scheme's default port, is
   equal to `publicOrigin.authority`, return `publicOrigin.authority`. So
   `board.example` and `board.example:443` give the same result for an `https`
   origin. The public origin comes first, so that this is also true when the
   bound addresses include the same host name.
3. Else, if the value, with port 80 as the default, is a bound authority, return
   it. This is the current behavior. An explicit bound authority, for example
   `board.example:4280`, stays available.
4. Else return `null`. For the setting `https://board.example` (port 443) on a
   loopback listener, `board.example:80` and `board.example:8443` give `null`.
   For the setting `https://board.example:8443`, `board.example:8443` passes.

`originAllowed(method, rawHeaders, authority)`:

1. `GET` and `HEAD` pass, and a missing or repeated `Origin` header fails, as
   now.
2. If there is a public origin and the `Origin` value is the same origin as
   `publicOrigin.origin`, the request passes. The value must have the form
   `scheme://host[:port]`, with no path, not even `/`. The board compares the
   scheme and the canonical authority (scheme default port filled in). So
   `https://board.example:443` is the same origin, and `https://board.example/`
   is refused.
3. Else the current rule applies: the value starts with `http://`, and its
   authority is equal to the request's authority. This rule applies only when
   the request's authority is a bound authority. A bound authority that is also
   the public authority keeps this rule. Without that limit, the request
   `Host: board.example` with `Origin: http://board.example:443` would pass for
   an `https` origin.
4. Else the request fails.

The policy trusts no forwarding headers. Without a public origin, step 2 of
`authority` and step 2 of `originAllowed` never run, so the current tests pass
unchanged.

### Cookie

`createServeAuth(environmentToken?, options?: { secureCookie?: boolean })`. When
`secureCookie` is true, the cookie is
`patchmill_serve=<token>; HttpOnly; Secure; SameSite=Strict; Path=/`. Else it
stays as now. `ServeAuth` gets `readonly configured: boolean`. It is true when
the token came from `environmentToken`.

### Server and startup line

`ServeOptions` gets `publicOrigin?: PublicOrigin`. `startServeServer` passes it
in the `Binding`. `Serving` does not change: `origin` and `url` stay the bound
`http://` address. Test fixtures and the browser checks in `scripts/` connect to
`Serving.origin` and log in with `Serving.url`, so these must stay reachable
addresses. `startServeServer` does not build the cookie. A direct caller that
passes an `https` public origin must also create its `ServeAuth` with
`secureCookie: true`, and a caller with an `http` public origin or no public
origin must not set it. The CLI derives both from one setting.

With an `https` public origin, the bound addresses still pass the `Host` check.
But the browser does not send a `Secure` cookie over plain HTTP to a
non-loopback address. So a browser log-in directly at a non-loopback bound
address is not supported in that setup. Use the public origin.

`parseServeArgs` accepts `--public-origin URL` and stores the result of
`parsePublicOrigin(value, "--public-origin")` in `ServeFlags.publicOrigin`.
`main` uses the flag. Without it, `main` reads `PATCHMILL_SERVE_PUBLIC_ORIGIN`
and parses it with that name. An empty environment value counts as not set.
`main` validates before it starts the control plane or loads data, so a bad
value has no effects. It calls
`createServeAuth(env.PATCHMILL_SERVE_TOKEN, { secureCookie: publicOrigin?.scheme === "https" })`.

`main` prints the board origin: `publicOrigin.origin` when it is set, else
`Serving.origin`. The startup line is:

- generated token: `Patchmill board: <board origin>/?token=<URL-encoded token>`.
  Without a public origin, this is the same text as now.
- configured token: `Patchmill board: <board origin>/` and, on the next line,
  `Use the token from PATCHMILL_SERVE_TOKEN to log in: <board origin>/?token=<token>`.
  The second line uses the text `<token>` literally, not the token.

The help text changes `Open the printed token link.` to
`Open the printed link. With PATCHMILL_SERVE_TOKEN, add ?token=<token> to it.`
The README says that a token with characters such as spaces, `+` or `&` must be
URL-encoded in that link.

The `--sample` label (`Patchmill sample data:`) follows the same rules. The
public origin works in file mode, control-plane mode and `--sample`.

The help text and the usage error list `--public-origin URL`. The README
`patchmill serve` section explains the public origin, the environment variable,
the `Secure` cookie and the new startup line. It says that deployments that
already logged a token should rotate it.

### What stays hidden

The default-port rules and the parser stay private to `request-policy.ts`.
Callers see `PublicOrigin`, `parsePublicOrigin` and the unchanged
`RequestPolicy` interface. Callers pass only values that `parsePublicOrigin`
returned. They do not build a `PublicOrigin` themselves, so its `authority`
field is always in the canonical form.

## Domain and architecture

This change extends one existing module. It adds no module, seam or adapter.
`request-policy.ts` already owns the host and origin rules. The public origin is
one more input to that module, not a new layer. Tests use the existing
interface: `createRequestPolicy(binding)` with `authority` and `originAllowed`,
and `startServeServer` with real HTTP requests.

The term **Public origin** is new. It is added to `GLOSSARY.md`. No ADR is
necessary: the choice is easy to reverse, and the issue already explains it.

## Frontend design

Frontend design does not apply. The change has no browser-visible layout, style
or interaction. The board pages stay the same.

## Proof

Automated tests, through the module interfaces:

- `request-policy.test.ts`: with `https://board.example`, `Host: board.example`
  and `Host: board.example:443` give `board.example:443`. `board.example:80`,
  `board.example:8443` and `evil.example` give `null`. The bound authorities
  still pass. With an `http` origin on port 80, both `Host` forms give
  `board.example:80`. When the listener is bound to the host name
  `board.example`, `Host: board.example` still gives `board.example:443`, and
  the explicit bound authority still gives the bound authority.
- `request-policy.test.ts`: a `POST` with `Origin: https://board.example`
  passes. `https://board.example:443` also passes. `http://board.example`,
  `http://board.example:443`, `https://board.example:8443`,
  `https://board.example/`, `https://evil.example` and `null` fail. The bound
  `http://` rule still works for bound authorities.
- `request-policy.test.ts`: `parsePublicOrigin` accepts `https://board.example`,
  `https://board.example/`, `http://board.example:8080` and
  `https://[::1]:8443`. It refuses `ftp://board.example`,
  `https://board.example/path`, `https://board.example?x`,
  `https://board.example#x`, `https://user@board.example`, `board.example` and
  an empty value, with the message above.
- `auth.test.ts`: `Secure` is in the cookie only with `secureCookie: true`.
  `configured` is true only for an environment token.
- `server-security.test.ts`: a real server with a public origin answers `GET /`
  with `Host: board.example` with 401, not 421. An authenticated
  `POST /api/board` with `Origin: https://board.example` gets 405 (the route
  allows only `GET, HEAD`), so it passed the origin check. The same `POST` with
  `Origin: https://evil.example` gets 403. Without the option, the `GET`
  gets 421.
- `args.test.ts`: `--public-origin` parses, refuses a bad value, and refuses a
  repeated flag.
- `main.test.ts`: with `PATCHMILL_SERVE_TOKEN` and a public origin, no output
  line contains the token, and the lines are exactly the configured-token lines
  with the public origin. With a generated token and a public origin, the board
  line starts with the public origin, and its `token` query value logs in
  through `auth.exchange`. Without a public origin, the line uses the bound
  origin. The flag wins over the environment variable. A bad environment value
  fails before the server, the data source or the control plane starts.

The existing `request-policy` and `server-security` tests must pass unchanged.
Some serve CLI tests (`main-modes.test.ts`) assert a fake `?token=test` link.
`main` now builds the link from the real token, so those assertions change: the
board line must log in through the captured auth. The control-plane API line
stays exactly the same.

## Companion artifacts

- `GLOSSARY.md`: [Public origin](../../GLOSSARY.md)

## Visual explanation

The request path below shows the two checks before token auth. The new parts are
the public-origin branches.

```mermaid
flowchart TD
    R[Request from browser or proxy] --> P{Public origin set and Host matches its authority?<br/>default port from the scheme}
    P -- yes --> O{Method GET or HEAD?}
    P -- no --> H{Host is a bound authority?<br/>default port 80}
    H -- yes --> O
    H -- no --> E421[421 Misdirected request]
    O -- yes --> A[Token auth: cookie or ?token=]
    O -- no --> Q{Origin is the public origin?<br/>no path, default port filled in}
    Q -- yes --> A
    Q -- no --> B{Host is bound and Origin is http://Host?}
    B -- yes --> A
    B -- no --> E403[403 Forbidden origin]
    A -- token exchange --> C[Set-Cookie: HttpOnly; Secure if https; SameSite=Strict]
```

The startup line depends only on where the token came from:

```text
token source              startup output
generated                 Patchmill board: <origin>/?token=<URL-encoded token>
PATCHMILL_SERVE_TOKEN     Patchmill board: <origin>/
                          Use the token from PATCHMILL_SERVE_TOKEN to log in: <origin>/?token=<token>
<origin> = public origin when set, else the bound http:// origin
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
