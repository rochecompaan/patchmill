import type { Host, Issue } from "../host/types.ts";
import { HostReadError } from "./host-read-error.ts";
import type { IssueText } from "./issue-text.ts";

const FRESH_MS = 30_000;
const MAX_ISSUES = 50;

/** Issues with their comments from the host, for the readers of a page. */
export function createIssueTextCache(input: {
  host: Pick<Host, "viewIssue">;
  now: () => Date;
  warn: (message: string) => void;
}): { read(issue: number): Promise<IssueText> } {
  /** The issue that was read last is at the end. */
  const kept = new Map<number, { issue: Issue; at: Date }>();
  const pending = new Map<number, Promise<IssueText>>();

  async function read(number: number): Promise<IssueText> {
    const earlier = kept.get(number);
    if (earlier) {
      kept.delete(number);
      kept.set(number, earlier);
      if (input.now().getTime() - earlier.at.getTime() < FRESH_MS)
        return answer(earlier, false);
    }
    try {
      const entry = {
        issue: await input.host.viewIssue(number),
        at: input.now(),
      };
      kept.delete(number);
      kept.set(number, entry);
      for (const oldest of kept.keys()) {
        if (kept.size <= MAX_ISSUES) break;
        kept.delete(oldest);
      }
      return answer(entry, false);
    } catch {
      // The error can hold command output: do not pass it on.
      input.warn(`Could not read issue #${number} from the host.`);
      if (earlier) return answer(earlier, true);
      throw new HostReadError("Could not read the issue from the host.");
    }
  }
  const answer = (entry: { issue: Issue; at: Date }, stale: boolean) => ({
    issue: entry.issue,
    readAt: entry.at.toISOString(),
    stale,
  });

  return {
    read(number) {
      let work = pending.get(number);
      if (!work) {
        work = read(number).finally(() => pending.delete(number));
        pending.set(number, work);
      }
      return work;
    },
  };
}
