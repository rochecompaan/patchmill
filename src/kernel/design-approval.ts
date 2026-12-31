import fs from "node:fs/promises";
import { join } from "node:path";
import type { Approvals } from "./approval.ts";
import type { PhaseRun } from "./launch.ts";

export type SessionRecord = {
  planningApproval?: PhaseRun["planningApproval"] | undefined;
};

/** Whether a session of an earlier Run attempt recorded a chat approval. */
async function recordsApproval(path: string): Promise<boolean> {
  try {
    const record = JSON.parse(await fs.readFile(path, "utf8")) as {
      sessions: SessionRecord[];
    };
    return record.sessions.some((session) => !!session.planningApproval);
  } catch {
    // A missing or damaged record approves nothing.
    return false;
  }
}

/**
 * Whether a person approved the system design: they merged a planning pull request,
 * or approved the documents in a chat of this or an earlier Run attempt.
 */
export async function designApproved(input: {
  approvals: Approvals;
  issueDir: string;
  sessions: readonly SessionRecord[];
}): Promise<boolean> {
  const { approvals, issueDir, sessions } = input;
  if (approvals.spec.merged || approvals.plan.merged) return true;
  if (sessions.some((session) => !!session.planningApproval)) return true;
  const runs = await fs.readdir(issueDir).catch(() => []);
  const recorded = await Promise.all(
    runs.map((run) => recordsApproval(join(issueDir, run, "result.json"))),
  );
  return recorded.includes(true);
}
