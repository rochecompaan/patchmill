import type { Host } from "../host/types.ts";
import type { Facts } from "./facts.ts";
import type { HumanChannel } from "./human-channel.ts";

/**
 * The Draft handoff of an interactive implementation: ask the maintainer
 * whether the draft pull request goes to review, and mark it ready on request.
 * Returns the facts for the Review wait. A ready pull request is not asked
 * about, and a host failure keeps the draft.
 */
export async function handOffDraft(input: {
  facts: Facts;
  issue: number;
  draftFirst: boolean;
  host: Pick<Host, "markPullRequestReady">;
  human: Pick<HumanChannel, "choosePullRequestReadiness" | "notify">;
  refresh: () => Promise<Facts>;
}): Promise<Facts> {
  const pr = input.facts.pullRequest;
  if (!pr || pr.state !== "open" || !pr.draft) return input.facts;
  const answer = await input.human.choosePullRequestReadiness({
    issue: input.issue,
    pullRequest: { number: pr.number, url: pr.url },
    draftFirst: input.draftFirst,
  });
  if (answer !== "ready") return input.facts;
  try {
    await input.host.markPullRequestReady(pr.number);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    input.human.notify(
      `Patchmill could not mark pull request #${pr.number} ready for review: ${reason}. It stays a draft. You can ask me to mark it ready.`,
    );
    return input.facts;
  }
  return input.refresh();
}
