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
