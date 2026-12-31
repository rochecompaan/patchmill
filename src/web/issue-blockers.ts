import type { Host, Issue } from "../host/types.ts";

const KEEP_MS = 60_000;
const MAX_READS = 4;

/**
 * Counts the open dependencies of an issue. The count of the issue listing
 * wins. Otherwise it reads the host, and keeps each answer for one minute, also
 * a failure (null).
 */
export function createIssueBlockers(input: {
  host: Pick<Host, "listIssueDependencies">;
  now: () => Date;
  warn: (message: string) => void;
}): (issue: Issue) => Promise<number | null> {
  type Answer = { until: number; value: Promise<number | null> };
  const answers = new Map<number, Answer>();
  const failing = new Set<number>();
  const queue: (() => void)[] = [];
  let open = 0;

  async function read(number: number): Promise<number | null> {
    if (open >= MAX_READS) await new Promise<void>((go) => queue.push(go));
    else open++;
    try {
      const dependencies = await input.host.listIssueDependencies(number);
      failing.delete(number);
      return dependencies.filter(({ state }) => state === "open").length;
    } catch {
      if (!failing.has(number))
        input.warn(`Could not read the dependencies of issue #${number}.`);
      failing.add(number);
      return null;
    } finally {
      // The next reader takes this place, so the count stays the same.
      const next = queue.shift();
      if (next) next();
      else open--;
    }
  }

  return (issue) => {
    if (issue.openBlockerCount !== undefined)
      return Promise.resolve(issue.openBlockerCount);
    const now = input.now().getTime();
    const kept = answers.get(issue.number);
    if (kept && now < kept.until) return kept.value;
    const answer: Answer = { until: Infinity, value: read(issue.number) };
    answers.set(issue.number, answer);
    void answer.value.then(() => {
      answer.until = input.now().getTime() + KEEP_MS;
    });
    return answer.value;
  };
}
