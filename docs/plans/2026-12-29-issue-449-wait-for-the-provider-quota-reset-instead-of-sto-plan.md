# Quota Wait Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use the sibling `executing-plans`
> skill to implement this plan inline. Steps use checkbox (`- [ ]`) syntax for
> tracking.

**Goal:** An Issue run that reaches a provider usage limit waits for a near
reset and then continues the same session.

**Architecture:** A pure parser reads the reset time. One new module wraps the
phase launch: it waits, continues the session, and returns one `PhaseRun`. The
console supplies the dialog through `HumanChannel`.

**Tech Stack:** TypeScript on Node 24, `node:test`, `Intl.DateTimeFormat`.

**Spec:**
[design](../specs/2026-12-29-issue-449-wait-for-the-provider-quota-reset-instead-of-sto-design.md)

## Plan inputs

- The spec and its
  [design page](../specs/2026-12-29-issue-449-wait-for-the-provider-quota-reset-instead-of-sto-design-page.html).
  There is no mockup.

## Global Constraints

- A reset at most 6 hours away starts a wait. Margin after the reset: 1 minute.
  Thus the longest single wait is 6 hours and 1 minute. Tolerance for a past
  clock time: 5 minutes.
- No new configuration key and no new dependency.
- The public stop reason never contains the provider's message.
- Use the exact texts in the spec sections "Interactive dialog" and "Texts".
- Times in texts are local `HH:MM` and include the margin.

## Review Focus

Each case has a test in the task that is named.

- The reset is after midnight, or the zone changes its clock before the reset
  (Task 1).
- The clock passes the reset while Pi retries: the run continues after the
  margin and does not wait 24 hours (Task 1).
- The timer closes the dialog in the browser too (Task 2).
- The maintainer presses Escape and then closes the console: shutdown does not
  hang (Task 2).
- `Try now` is too early: the dialog opens again (Task 3).
- The session cannot continue: the run stops and prints the reason, with no loop
  (Task 3).

### Task 1: Classify the failure and read the reset time

**Files:**

- Create: `src/kernel/quota-reset.ts`, `src/kernel/quota-reset.test.ts`
- Modify: `src/kernel/provider-failure.ts`,
  `src/kernel/provider-failure.test.ts`
- Modify: `src/workflow/unattended.ts` (`provider.signIn` becomes
  `provider.kind === "signIn"`)

**Interfaces:**

- `quotaReset(message: string, now: Date): Date | undefined`
- `clockText(date: Date): string`
- `ProviderFailure = { readonly message: string; readonly kind: "signIn" | "quota" | "other" }`
- `readSessionEnd(sessionDir: string): Promise<SessionEnd>`, which never throws:

```ts
export type SessionEnd = {
  /** The last assistant message, when it is a Provider failure. */
  failure?: ProviderFailure;
  /** The entry timestamp of that failure. */
  failedAt?: string;
  /** The entry timestamp of the last assistant message with a `stopReason`
   * other than "error" and "aborted". */
  lastReplyAt?: string;
};
```

- [ ] **Step 1: Write the failing parser tests**

```ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { quotaReset } from "./quota-reset.ts";

const CLAUDE =
  "Claude quota exceeded — rate limit (five_hour) — resets 1:20:00 PM: You've hit your 5-hour limit · resets 1:20pm (Africa/Johannesburg)";
const cases: [name: string, message: string, now: string, reset?: string][] = [
  [
    "the zoned time wins over the local time",
    CLAUDE,
    "2026-11-29T11:11:32Z",
    "2026-11-29T11:20:00Z",
  ],
  [
    "an hour without minutes",
    "resets 3pm (America/New_York)",
    "2026-11-29T18:00:00Z",
    "2026-11-29T20:00:00Z",
  ],
  [
    "after midnight is the next day",
    "resets 12:30am (UTC)",
    "2026-11-29T23:50:10Z",
    "2026-11-30T00:30:00Z",
  ],
  [
    "seconds count",
    "resets 1:20:45 PM (UTC)",
    "2026-11-29T13:00:00Z",
    "2026-11-29T13:20:45Z",
  ],
  [
    "a time 4 minutes ago has occurred",
    "resets 1:20pm (UTC)",
    "2026-11-29T13:24:00Z",
    "2026-11-29T13:20:00Z",
  ],
  [
    "a time before midnight has occurred",
    "resets 11:58pm (UTC)",
    "2026-11-30T00:01:00Z",
    "2026-11-29T23:58:00Z",
  ],
  [
    "a time 6 minutes ago is tomorrow",
    "resets 1:20pm (UTC)",
    "2026-11-29T13:26:00Z",
    "2026-11-30T13:20:00Z",
  ],
  [
    "the clock goes forward",
    "resets 3:30am (America/New_York)",
    "2026-03-08T06:30:00Z",
    "2026-03-08T07:30:00Z",
  ],
  [
    "the clock goes back",
    "resets 3:30am (America/New_York)",
    "2026-11-01T04:30:00Z",
    "2026-11-01T08:30:00Z",
  ],
  [
    "a repeated time is the later one",
    "resets 1:30am (America/New_York)",
    "2026-11-01T04:30:00Z",
    "2026-11-01T06:30:00Z",
  ],
  [
    "a skipped time is not today",
    "resets 2:30am (America/New_York)",
    "2026-03-08T06:30:00Z",
    "2026-03-09T06:30:00Z",
  ],
  [
    "relative minutes",
    "You have hit your ChatGPT usage limit (plus plan). Try again in ~123 min.",
    "2026-11-29T10:00:00Z",
    "2026-11-29T12:03:00Z",
  ],
  [
    "no time",
    "Codex error: The usage limit has been reached",
    "2026-11-29T10:00:00Z",
  ],
  [
    "a seven-day limit",
    "rate limit (seven_day) — resets 1:20:00 PM",
    "2026-11-29T10:00:00Z",
  ],
  [
    "a numeric seven-day limit",
    "rate limit (7_day) — resets 1:20:00 PM",
    "2026-11-29T10:00:00Z",
  ],
  [
    "a weekly limit",
    "You've hit your weekly limit · resets 1:20pm (UTC)",
    "2026-11-29T10:00:00Z",
  ],
  ["an unknown zone", "resets 1:20pm (Not/AZone)", "2026-11-29T10:00:00Z"],
  ["an impossible time", "resets 13:99pm (UTC)", "2026-11-29T10:00:00Z"],
];
for (const [name, message, now, reset] of cases)
  test(name, () => {
    assert.deepEqual(
      quotaReset(message, new Date(now)),
      reset === undefined ? undefined : new Date(reset),
    );
  });

test("a time without a zone is local", () => {
  assert.deepEqual(
    quotaReset("resets 1:20:00 PM", new Date(2026, 10, 29, 12, 0)),
    new Date(2026, 10, 29, 13, 20),
  );
});
```

- [ ] **Step 2: Write the failing provider failure tests**

In `provider-failure.test.ts`, change each `signIn: true` to `kind: "signIn"`,
each `signIn: false` to `kind: "other"`, and
`assert.equal(explained.failure.signIn, true)` to
`assert.equal(explained.failure.kind, "signIn")`. Move
`429 Too Many Requests: rate limit reached` to a new test:

```ts
test("providerFailure classifies usage limits", () => {
  for (const message of [
    "Claude quota exceeded — rate limit (five_hour) — resets 1:20:00 PM",
    "You have hit your ChatGPT usage limit. Try again in ~5 min.",
    "429 Too Many Requests: rate limit reached",
    "403 Forbidden: quota exceeded",
  ])
    assert.deepEqual(providerFailure(failed(message)), {
      message,
      kind: "quota",
    });
});
```

Also add:

- `explainProviderFailure` with a quota failure for issue 9 gives the public
  reason
  `The model request failed: the provider's usage limit is reached. Run patchmill run-once --issue 9 after the limit resets.`
- `readSessionEnd` on a file with a good reply at `T1`, an aborted reply at
  `T2`, and a quota failure at `T3` gives `failure.kind === "quota"`,
  `failedAt === T3`, and `lastReplyAt === T1`. On a missing directory it gives
  `{}`.

- [ ] **Step 3: Run the tests to make sure that they fail**

Run:
`node --test src/kernel/quota-reset.test.ts src/kernel/provider-failure.test.ts`

Expected: FAIL. `quota-reset.ts` and `readSessionEnd` do not exist.

- [ ] **Step 4: Create `quota-reset.ts`**

```ts
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const PAST_TOLERANCE_MS = 5 * MINUTE;
const LONG_LIMIT = /week|month|seven[_ -]?day|7[_ -]?day/i;
const CLOCK = String.raw`\bresets (?:at )?(\d{1,2})(?::(\d{2}))?(?::(\d{2}))? ?([ap])m\b`;
const ZONED = new RegExp(String.raw`${CLOCK} \(([^)]+)\)`, "i");
const LOCAL = new RegExp(CLOCK, "i");
const RELATIVE = /\btry again in ~?(\d+) min/i;

/** The wall clock of `instant` in `zone`, as if it were UTC. */
function wallClock(instant: number, zone: string | undefined): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    ...(zone === undefined ? {} : { timeZone: zone }),
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(instant);
  const part = (type: string) =>
    Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(
    part("year"),
    part("month") - 1,
    part("day"),
    part("hour"),
    part("minute"),
    part("second"),
  );
}

/** The instant of a wall clock time. A repeated time gives the later one, so
 * that a run is never early. A skipped time gives nothing. */
function instantOf(wall: number, zone: string | undefined) {
  const matches = [wall - DAY, wall + DAY]
    .map((near) => wall - (wallClock(near, zone) - near))
    .filter((instant) => wallClock(instant, zone) === wall);
  return matches.length ? Math.max(...matches) : undefined;
}

function nextClockTime(
  match: RegExpMatchArray,
  zone: string | undefined,
  now: number,
): Date | undefined {
  const [hour, minute, second] = [match[1], match[2] ?? 0, match[3] ?? 0].map(
    Number,
  ) as [number, number, number];
  if (hour < 1 || hour > 12 || minute > 59 || second > 59) return undefined;
  const time =
    (((hour % 12) + (match[4]!.toLowerCase() === "p" ? 12 : 0)) * 60 + minute) *
      MINUTE +
    second * 1000;
  try {
    const midnight = Math.floor(wallClock(now, zone) / DAY) * DAY;
    for (const day of [-1, 0, 1]) {
      const instant = instantOf(midnight + day * DAY + time, zone);
      if (instant !== undefined && instant >= now - PAST_TOLERANCE_MS)
        return new Date(instant);
    }
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
  }
  return undefined;
}

/** The time when the provider's usage limit resets, or undefined. */
export function quotaReset(message: string, now: Date): Date | undefined {
  if (LONG_LIMIT.test(message)) return undefined;
  const zoned = ZONED.exec(message);
  if (zoned) return nextClockTime(zoned, zoned[5], now.getTime());
  const local = LOCAL.exec(message);
  if (local) return nextClockTime(local, undefined, now.getTime());
  const relative = RELATIVE.exec(message);
  return relative
    ? new Date(now.getTime() + Number(relative[1]) * MINUTE)
    : undefined;
}

/** Local HH:MM. */
export function clockText(date: Date): string {
  const two = (value: number) => String(value).padStart(2, "0");
  return `${two(date.getHours())}:${two(date.getMinutes())}`;
}
```

- [ ] **Step 5: Change `provider-failure.ts`**

Test the quota patterns before the sign-in patterns: quota, rate limit, usage
limit, too many requests, and `\b429\b`. Allow a space, `_`, or `-` between the
words. Build `lastProviderFailure` on `readSessionEnd`. Change
`src/workflow/unattended.ts`.

- [ ] **Step 6: Run the tests**

Run:
`node --test src/kernel/quota-reset.test.ts src/kernel/provider-failure.test.ts "src/workflow/*.test.ts" && npm run check:types`

Expected: all pass.

- [ ] **Step 7: Commit**

```bash
git add src/kernel/quota-reset.ts src/kernel/quota-reset.test.ts src/kernel/provider-failure.ts src/kernel/provider-failure.test.ts src/workflow/unattended.ts
git commit -m "feat(kernel): classify usage limits and read the reset time"
```

### Task 2: The dialog and the continued launch

**Files:**

- Modify: `src/kernel/human-channel.ts`, `test-support/fake-human.ts`
- Modify: `src/console/controller.ts`, `src/console/controller.test.ts`
- Modify: `src/kernel/launch.ts`, `src/kernel/launch.test.ts`
- Modify: `src/console/worker-launcher.ts`,
  `src/console/worker-launcher.test.ts`

**Interfaces:**

- Consumes: `clockText`, `withDialogWait`, `QUESTION_CLOSED_STATUS`.
- `PhaseLaunch` gets `sessionFile?: string` and `appendLogs?: boolean`.
- `controller.ts` exports `TRY_NOW = "Try now"` and
  `STOP_RUN = "Stop at Needs Info"`.
- `HumanChannel` gets:

```ts
/** Offers a choice during a Quota wait. The kernel aborts `signal` at the
 * end of the wait, and the answer is then "continue". A dismissed or missing
 * dialog does not end the wait. "quit" means that the console closes. */
awaitQuotaReset(input: {
  until: Date;
  signal: AbortSignal;
}): Promise<"continue" | "stop" | "quit">;
```

- [ ] **Step 1: Write the failing controller tests**

Build the controller with a fake `select` that records its title, options, and
signal, as `readinessSetup` does. In each test, first assert that `select` was
called, and only then await the answer. End each test with
`controller.shutdown()`. `until` is a local 13:21.

- `the quota dialog maps its answers`: `Try now` gives `continue`, and
  `Stop at Needs Info` gives `stop`. The title is
  `The model provider's usage limit is reached. The worker continues at 13:21.`
  The options are in that order.
- `the end of the wait closes the dialog and continues`: `select` stays pending
  until its signal aborts. Abort the input `signal`. The answer is `continue`,
  and `setStatus` got `QUESTION_CLOSED_STATUS` with the title and then with
  `undefined`.
- `Escape keeps the wait`: `select` returns `undefined`. The promise is still
  pending after `tick()`, and gives `continue` after `signal` aborts.
- `shutdown after Escape quits`: the answer is `quit`.
- `without a dialog the run waits`: build the controller without `select`. The
  promise is still pending after `tick()`, and gives `continue` after `signal`
  aborts. This test has no `select` call to assert.
- `the quota dialog is a Run wait`: with `recordingTracker()`, one wait of kind
  `dialog` has the reason `Usage limit: continues at 13:21`, and closes with the
  dialog.

- [ ] **Step 2: Write the failing launcher tests**

- `launch.test.ts`:
  `a continued launch opens the session file and keeps the log`. With
  `sessionFile` and `appendLogs: true`, the arguments have `--session <file>`,
  and `session-1.log` keeps its earlier text.
- `worker-launcher.test.ts`:
  `a failed worker continues with its log and session`. Run a worker, and
  complete `run-1` with `state: "failed"`, the output `first part`, and a
  `sessionFile` that ends with a quota failure. Add a good reply to the same
  file. Resume with `appendLogs: true`, and complete `run-2` with that file and
  a valid result. The result is `done`, the `resume` request has the id `run-1`,
  the log has both outputs, and the copy in `launch.sessionDir` has the new
  reply.

- [ ] **Step 3: Run the tests to make sure that they fail**

Run:
`node --test src/console/controller.test.ts src/kernel/launch.test.ts src/console/worker-launcher.test.ts`

Expected: the new tests FAIL, because `awaitQuotaReset` does not exist and the
launchers ignore the new fields.

- [ ] **Step 4: Implement the dialog and the launchers**

- `awaitQuotaReset` joins the input signal and `dialogs.signal` with
  `AbortSignal.any` and gives the result to `select` inside `withDialogWait`.
  After no answer or an error, it waits for the joined signal. It returns `quit`
  when the controller is closing.
- When the input signal closes an open dialog, publish `QUESTION_CLOSED_STATUS`
  through `deps.workflow?.setStatus`, as `ask` in `workflow-participant.ts`
  does.
- `rpcModeLauncher` passes `sessionFile` and `appendLogs` to `PiRpcOptions`.
- `writeLog` in `worker-launcher.ts` keeps the old text of `launch.logPath` when
  `launch.appendLogs` is set. Read it once, before the first write, because the
  Result reminder writes the log a second time.
- In `fake-human.ts`, `awaitQuotaReset` records `quota-wait`. It returns
  `script.onQuotaWait?.(input)`, or waits for `input.signal` and returns
  `continue`.

- [ ] **Step 5: Run the tests**

Run:
`node --test "src/console/*.test.ts" src/kernel/launch.test.ts && npm run check:types`

Expected: all pass.

- [ ] **Step 6: Commit**

```bash
git add src/kernel/human-channel.ts src/kernel/launch.ts src/kernel/launch.test.ts src/console test-support/fake-human.ts
git commit -m "feat(console): offer a choice while a usage limit resets"
```

### Task 3: Wait and continue the session

**Files:**

- Create: `src/kernel/quota-wait.ts`, `src/kernel/quota-wait.test.ts`
- Create: `src/process/sleep.ts` (move `sleep` out of
  `src/cli/commands/run/main.ts`, and import it there)
- Modify: `src/kernel/run-once.ts` (the `launchPhase` call, `explainResult`,
  `RunOnceDeps`)
- Modify: `src/kernel/launch.ts` (`PhaseRun`), `src/kernel/provider-failure.ts`
- Modify: `test-support/fake-pi.mjs`
- Modify: `site/src/content/docs/using-patchmill/run-once.md`,
  `site/src/content/docs/using-patchmill/run.md`
- Test: `src/kernel/run-once-quota.test.ts`

**Interfaces:**

- Consumes: `quotaReset`, `clockText`, `readSessionEnd`, `newestSessionFile`,
  `launchPhase`, `HumanChannel.awaitQuotaReset`.
- `sleep(ms: number, signal: AbortSignal): Promise<void>` resolves early when
  `signal` aborts.
- `RunOnceDeps` gets `sleep?: typeof sleep`, for tests.
- `PhaseRun` gets `providerFailure?: ProviderFailure`: the failure to explain
  when the session file cannot show it.
- `explainProviderFailure(result, sessionDir, issue, known?: ProviderFailure)`
  uses `known` instead of the session file when it is given.
- `quota-wait.ts`:

```ts
export function launchWithQuotaWaits(input: {
  launch: PhaseLaunch;
  launcher: PhaseLauncher;
  human?: HumanChannel;
  feedback?: string;
  guidance?: string;
  now: () => Date;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  report: (line: string) => Promise<void>;
}): Promise<PhaseRun>;
```

- [ ] **Step 1: Write the failing module tests**

In `quota-wait.test.ts`, use a temporary `sessionDir` and a clock variable. The
default `sleep` adds `ms` to the clock. The tests with an early human answer use
a `sleep` that stays pending until its signal aborts, and assert that it
aborted. The fake launcher records each launch and appends the scripted entries
of that call to `sessionDir/s.jsonl`, with timestamps. A quota entry uses
`You have hit your ChatGPT usage limit. Try again in ~5 min.`, with other
minutes where the table says so.

The first test, `waits 1 minute past the reset and continues the same session`,
scripts a good reply and a quota failure, and then a valid result. It asserts:

```ts
assert.deepEqual(run.result, { ok: true, result: done });
assert.equal(clock.getTime() - start.getTime(), 6 * 60_000);
assert.equal(launches.length, 2);
const [first, second] = [launches[0]!, launches[1]!];
assert.equal(second.sessionFile, join(sessionDir, "s.jsonl"));
assert.equal(second.appendLogs, true);
assert.equal(second.sessionDir, first.sessionDir);
assert.notEqual(second.promptPath, first.promptPath);
assert.match(
  lines[0]!,
  /^The model provider's usage limit is reached\. Patchmill waits until \d\d:\d\d and then continues the same session\.$/,
);
assert.equal(lines[1], "Patchmill continues the session.");
```

Add one test for each of these cases. Each asserts the number of launches and
the returned run:

| Test name                                              | Script                                                      | Launches |
| ------------------------------------------------------ | ----------------------------------------------------------- | -------- |
| `a second limit after progress waits again`            | quota; good reply and quota; valid result                   | 3        |
| `a second limit without progress stops`                | quota; quota. The last line is the "again" text             | 2        |
| `an aborted reply is not progress`                     | quota; aborted reply and quota                              | 2        |
| `a launch that throws stops with the first run`        | quota; throws `spawn failed`, which the last line has       | 2        |
| `a launch without a new message names its reason`      | quota; no entry, reason `pi-subagents: gone`                | 2        |
| `a launch without a message or a reason names the log` | quota; no entry, `missing: true`. The last line has the log | 2        |
| `no wait without a reset time`                         | `Codex error: The usage limit has been reached`             | 1        |
| `waits for a reset 6 hours away`                       | 360 minutes, then a valid result. The clock moves 361       | 2        |
| `no wait for a reset more than 6 hours away`           | 361 minutes                                                 | 1        |
| `no sleep when the wait is already over`               | reset 2 minutes ago as a local clock time; valid result     | 2        |
| `no wait after a timeout, an abort, or a Stall limit`  | three subtests with a quota entry                           | 1        |
| `a stop signal during the wait returns an abort`       | `sleep` aborts `launch.signal`; `session.aborted` is true   | 1        |
| `the Stalls of both parts are added`                   | one Stall in each call; `run.stalls.length` is 2            | 2        |
| `interactive planning never waits`                     | human channel, phase `planning`, quota                      | 1        |
| `Try now can be repeated without progress`             | human answers `continue` early, 2 times                     | 3        |
| `Stop returns the failed run`                          | human answers `stop`                                        | 1        |
| `Quit returns an abort`                                | human answers `quit`                                        | 1        |
| `the worker continues at the end of the wait`          | human answers `continue` only when `signal` aborts          | 2        |

- [ ] **Step 2: Run them to make sure that they fail**

Run: `node --test src/kernel/quota-wait.test.ts`

Expected: FAIL, because the module does not exist.

- [ ] **Step 3: Implement the module**

- `launchWithQuotaWaits` calls `launchPhase` first. For interactive planning it
  returns that run at once.
- Sleep in parts of at most 30 seconds until `now()` reaches the end, so that
  the wait follows the wall clock.
- With a human, run the timer and `awaitQuotaReset` together. The timer aborts
  the signal at the end. An answer stops the timer. Record whether the wait
  completed, because only a completed wait uses the progress rule.
- Compare `lastReplyAt` before and after a continuation for progress.
- Write the prompt to `quota-continue.md` beside `launch.promptPath`:

```text
The model provider's usage limit stopped this session. Patchmill now continues it. Check which work is already done, also in subagent runs that stopped. Then continue the task, and end with the result that the task asks for.
```

- Unattended: call `launcher` with the new `promptPath`, `sessionFile` from
  `newestSessionFile`, and `appendLogs: true`. Interactive: call
  `human.resumeImplementation` with `appendLogs: true` and the prompt text.
- A continuation cannot continue in two cases: it throws, or it returns an
  invalid result with the same `failedAt` and `lastReplyAt` and without an
  abort, a timeout, or a Stall limit. Report
  `The session could not continue: <reason>` and return the run from before the
  wait, with `providerFailure` set to its usage limit. The reason is the error's
  message, or `run.result.reason` when `missing` is not set, or
  `see <launch.logPath>`.
- An abort returns the run with
  `session: { exitCode: null, timedOut: false, aborted: true }`.

- [ ] **Step 4: Run the module tests**

Run: `node --test src/kernel/quota-wait.test.ts`

Expected: all pass.

- [ ] **Step 5: Let the fake Pi continue a session**

In `fake-pi.mjs`, replace the `fs.writeFile` of `fake.jsonl`:

```js
// A continued session keeps its earlier entries, as Pi does.
const continued = process.argv.indexOf("--session");
await (continued >= 0 ? fs.appendFile : fs.writeFile)(
  continued >= 0 ? process.argv[continued + 1] : join(sessionDir, "fake.jsonl"),
  '{"usage":{"input":100,"output":20,"cost":{"total":0.05}}}\n' +
    (step.sessionEntries ?? [])
      .map((entry) => `${JSON.stringify(entry)}\n`)
      .join(""),
);
```

- [ ] **Step 6: Write the failing run tests**

In `run-once-quota.test.ts`, seed the spec and plan and approve them, as `setup`
in `run-once-stalls.test.ts` does. Make `now` and `sleep` share a clock. The
quota step has the shape of the step in
`a phase that ends with a Provider failure names it`
(`run-once-failures.test.ts`): `stdout: ""`, `stopReason: "error"`,
`exitCode: 1`, and the same `errorMessage` in the reply and in a session entry
with a timestamp. The message is
`You have hit your ChatGPT usage limit. Try again in ~5 min.`

- `an unattended run continues after the reset`: steps are the quota step and
  `implement`. The outcome is `completed`, and `result.sessions.length` is 1.
  The second line of `<script>.args.log` has `--session` and the path of
  `sessions/1/fake.jsonl`. That file still has the quota entry.
  `sumSessionUsage` of the `sessions` directory gives 40 output tokens.
  `history.jsonl` has the wait line.
- `a limit without a reset time stops at Needs Info`, with
  `Codex error: The usage limit has been reached`: the outcome label is
  `needsInfo`, and the summary has the public reason and not the provider's
  message.
- `a stop signal during the wait pauses the run`: the outcome is `paused`, and
  the issue keeps `in-progress`.
- `a failed continuation keeps the usage limit as its reason`: with `fakeHuman`,
  replace `resumeImplementation` by a function that appends a good reply to
  `fake.jsonl` in `launch.sessionDir` and then throws `disk full`. The summary
  has the public usage limit reason and not `disk full`. The CLI output has
  `The session could not continue: disk full`.
- `an interactive run resumes the worker`: with `fakeHuman`, `calls` has
  `quota-wait` and then a `resume:` entry, and then `wait:review`.

- [ ] **Step 7: Run them to make sure that they fail**

Run: `node --test src/kernel/run-once-quota.test.ts`

Expected: the tests FAIL, except the second one. It passes, because Task 1 added
its reason. It protects the case without a wait.

- [ ] **Step 8: Use the module in `run-once.ts`**

Replace the `launchPhase` call with `launchWithQuotaWaits`. Give it `deps.now`,
`deps.sleep`, and a `report` that calls `progressOutput("stderr", line)`. Give
`launched.providerFailure` to `explainResult`, which passes it on as `known`.
Keep the `finally` block that clears the liveness line.

- [ ] **Step 9: Document the wait**

- In `run-once.md`, under "Supervision and cleanup", add a paragraph on the
  Quota wait: the conditions, the 6-hour limit, the 1-minute margin, the dialog,
  and the stop at Needs Info. Add "a provider usage limit without a near reset
  time" to the Needs Info row of the outcome table.
- In `run.md`, after the Needs Info rule, say that the Runner starts no other
  issue during a Quota wait and that one stop signal ends the wait.

- [ ] **Step 10: Run the full checks**

Run: `npm test && npm run lint`

Expected: exit code 0, and `All <total> test files reported completely.`

- [ ] **Step 11: Commit**

```bash
git add src test-support/fake-pi.mjs site/src/content/docs/using-patchmill
git commit -m "feat(kernel): wait for the usage limit to reset and continue the session"
```

## Planning review

### 2026-12-29, combined pass

- Scope: this document and the spec. Base revision: `12b112c`.
- Reviewer: `reviewer`, model `openai-codex/gpt-6.3-astra` (configured),
  thinking medium, fresh context.
- Reviewed body SHA-256 at the confirmation: spec
  `63be21e83de3992e6d75b414fe2ab9f03ca8a8502d76c41810db90c564cb4318`, plan
  `9bd5163914216b5223c5389fef8b0fbc113340ec7cc765107a4ff2e379123232`. The hashes
  of the first pass were not recorded.
- Compared with the spec body above, which was in scope. Design page object:
  `658b92cd4363c751d3bc54d9d13e29fb76b472c5`.
- Survey: the wait belongs at the phase launch. The Pi launcher and pi-subagents
  can continue a failed session.
- First pass, all accepted: B1 browser dialog stays open (question-closed
  status). B2 reset arithmetic (real zone offsets, tested code). B3 a missed
  `signIn` assertion. B4 fixtures lose session evidence (full error, appending
  fake Pi, failed worker test). B5 failed continuation (both cases defined). B6
  page rules (time forms and exclusions added). S1 to S3 task order, new reply,
  and timing tests.
- Confirmation: B1 to B4 and S1 to S3 are resolved. Three blockers remained: B5
  the public reason came from the changed session file, B6 "6 hours" without the
  margin, and B7 strict type errors in a test snippet.
- After the confirmation, all three were accepted and corrected. No reviewer has
  examined these corrections.
- Limits: no live provider, browser, or worker.
- Final body SHA-256, after these corrections:
  `3ddcb75bb3bcab28967342f2decf1bb55585a19148426b6276f2ee5ae2689b26`. Outcome:
  `blocked`.

### 2026-12-29, second combined pass

- Requested by the maintainer. Scope: this document and the spec. Base revision:
  `12b112c`.
- Reviewer: `reviewer`, model `openai-codex/gpt-6.3-astra` (configured),
  thinking medium, fresh context.
- Reviewed body SHA-256, first pass: spec
  `e4ce9a4bf0e531944a097dd9ea4e40116a09f678594ee8cc2d5c62ac5ab625b5`, plan
  `3ddcb75bb3bcab28967342f2decf1bb55585a19148426b6276f2ee5ae2689b26`.
- Reviewed body SHA-256, confirmation: spec
  `e4ce9a4bf0e531944a097dd9ea4e40116a09f678594ee8cc2d5c62ac5ab625b5`, plan
  `e1d805e5c423ea3ae852beeaac0ee9bc862ec761e72906871172d3de44ed9675`.
- Compared with the spec body above, which was in scope. Design page object:
  `9b59b0d5357741a04bbe7f927d39d4f53945baf0`.
- Survey: the phase launch is the correct place for the wait, and the module and
  its seams are justified. No ADR or glossary conflict.
- B5, B6, and B7 of the earlier pass are resolved.
- C1, blocker, accepted: the design page did not say that a usage limit wins
  over a refused sign-in. The page has a new rule, and a qualified sign-in line.
- C2, suggestion, accepted: the plan also recognizes `7_day`, with a test.
- C3, suggestion, accepted: the plan tests the wait without a dialog.
- Confirmation: C1, C2, and C3 are resolved. No new blocker.
- Limits: no live provider, browser, or worker. The planned code and tests were
  not run as a whole.
- Final body SHA-256:
  `e1d805e5c423ea3ae852beeaac0ee9bc862ec761e72906871172d3de44ed9675`. Outcome:
  `ready`.
