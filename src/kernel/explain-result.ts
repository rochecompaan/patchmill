import type { PhaseRun } from "./launch.ts";
import {
  explainProviderFailure,
  providerFailureNotice,
} from "./provider-failure.ts";
import { explainMissingResult } from "./unfinished-runs.ts";

/**
 * Names the cause when a phase session ended on its own without a valid
 * result. The message of a Provider failure goes only to `report`, which is
 * local output.
 */
export async function explainRun(
  run: PhaseRun,
  input: {
    sessionDir: string;
    issue: number;
    report: (line: string) => Promise<void>;
  },
): Promise<PhaseRun> {
  const { result, session, stallBlock, providerFailure } = run;
  if (session.timedOut || session.aborted || stallBlock) return run;
  const { sessionDir, issue, report } = input;
  const provider = await explainProviderFailure(
    result,
    sessionDir,
    issue,
    providerFailure,
  );
  if (!provider)
    return { ...run, result: await explainMissingResult(result, sessionDir) };
  await report(providerFailureNotice(provider.failure));
  return { ...run, result: provider.result };
}
