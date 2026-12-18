import { loadConfig } from "../../../config/config.ts";
import { newestClaimedRetro } from "../../../kernel/retro-record.ts";
import { issueRunsDir } from "../../../kernel/retro-session.ts";
import {
  assertRealSourceFolders,
  collectRetroSources,
  renderRetroSourceMap,
} from "../../../kernel/retro-sources.ts";
import { DEFAULT_OUTPUT, type CliOutput } from "../../output.ts";
import { errorText, isHelp, issueNumber } from "../issue-args.ts";

const HELP = `Usage: patchmill retro sources --issue N
Print the Retro source map of the newest claimed Retro of an issue: each session file and run record of the Run attempts that it covers, with its role, model and token use.
The command reads only. It shows a Retro only after the Retro has been claimed, so claim the Retro first. A newer Issue run end without a claim does not show.
Run it from the checkout that owns the runs folder.`;

type Options = { repoRoot?: string; output?: CliOutput };

export async function main(
  args: string[] = process.argv.slice(2),
  options: Options = {},
): Promise<number> {
  const output = options.output ?? DEFAULT_OUTPUT;
  if (isHelp(args) || (args[0] === "sources" && isHelp(args.slice(1)))) {
    output.stdout(HELP);
    return 0;
  }
  const n =
    args.length === 3 && args[0] === "sources" && args[1] === "--issue"
      ? issueNumber(args[2])
      : undefined;
  if (n === undefined) {
    output.stderr(
      args[0] === "sources"
        ? "Use sources --issue N with a positive integer issue number."
        : `Unknown retro subcommand: ${args[0] ?? "(none)"}`,
    );
    output.stderr(HELP);
    return 1;
  }
  try {
    const repoRoot = options.repoRoot ?? process.cwd();
    const config = await loadConfig(repoRoot);
    const issueDir = issueRunsDir(config, repoRoot, n);
    let map: string;
    let heading: string;
    try {
      const claimed = await newestClaimedRetro(issueDir);
      if (!claimed) {
        output.stderr(`Issue #${n}: no Retro has been claimed.`);
        return 1;
      }
      heading = `Retro ${claimed.retroId} covers Issue run end ${claimed.end}.`;
      await assertRealSourceFolders(claimed, issueDir);
      const sources = await collectRetroSources(claimed, issueDir);
      map = renderRetroSourceMap(sources, { issueDir, since: claimed.since });
    } catch (error) {
      throw new Error(`Retro sources unavailable: ${errorText(error)}`, {
        cause: error,
      });
    }
    output.stdout(heading);
    output.stdout("");
    output.stdout(map.replace(/\n$/u, ""));
    return 0;
  } catch (error) {
    output.stderr(`Issue #${n}: ${errorText(error)}`);
    return 1;
  }
}
