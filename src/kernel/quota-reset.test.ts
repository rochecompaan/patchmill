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
