import fs from "node:fs/promises";
import { join } from "node:path";
import type { CommandRunner } from "../../process/command.ts";

/** The Event ledger file in the clone directory. */
export const EVENT_LEDGER_FILE = "ledger.sqlite";

/**
 * The Patchmill directory of the clone: `<git-common-dir>/patchmill`, with the
 * common directory resolved to its real path. Linked worktrees share it;
 * separate clones do not.
 */
export async function patchmillCloneDir(
  repoRoot: string,
  runner: CommandRunner,
): Promise<string> {
  const result = await runner(
    "git",
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    { cwd: repoRoot },
  );
  if (result.code !== 0)
    throw new Error(
      `Cannot find the Git common directory: ${result.stderr.trim()}`,
    );
  const common = await fs.realpath(result.stdout.trim());
  return join(common, "patchmill");
}
