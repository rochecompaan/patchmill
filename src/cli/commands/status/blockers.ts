import type { Host } from "../../../host/types.ts";
import {
  blockerNote,
  type WorkflowStatus,
} from "../../../kernel/workflow-state.ts";
import { cleanValue } from "../../../kernel/terminal-layout.ts";

export type BlockerHost = Pick<Host, "repository" | "listIssueDependencies">;
const message = (error: unknown) =>
  cleanValue(error instanceof Error ? error.message : String(error));

export async function readBlockers(
  candidates: number[],
  host: BlockerHost,
  /** The owner/repo name; called only when there are candidates. */
  repositoryName: () => Promise<string>,
  statusOf: (issue: number) => Promise<WorkflowStatus | undefined>,
  warn: (message: string) => void,
): Promise<Map<number, string>> {
  const results = new Map<number, string>();
  if (!candidates.length) return results;
  let repository: string;
  try {
    repository = await repositoryName();
  } catch (error) {
    warn(`Cannot read blockers: ${message(error)}`);
    for (const n of candidates) results.set(n, "Blockers unknown");
    return results;
  }
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(8, candidates.length) }, async () => {
      while (next < candidates.length) {
        const n = candidates[next++]!;
        try {
          const dependencies = await host.listIssueDependencies(n);
          const open = await Promise.all(
            dependencies
              .filter((d) => d.state === "open")
              .map(async (d) => {
                if (d.repository.toLowerCase() !== repository.toLowerCase())
                  return `${cleanValue(d.repository)}#${d.number}`;
                let note = "";
                try {
                  note = blockerNote(await statusOf(d.number));
                } catch {
                  // Status is best effort; the dependency still blocks work.
                }
                return `#${d.number}${note}`;
              }),
          );
          if (open.length) results.set(n, `Blocked by ${open.join(", ")}`);
        } catch (error) {
          results.set(n, "Blockers unknown");
          warn(`Cannot read blockers for issue #${n}: ${message(error)}`);
        }
      }
    }),
  );
  return results;
}
