import { stat } from "node:fs/promises";
import { loadConfig } from "../../../config/config.ts";
import { readIssueCostReport } from "../../../kernel/issue-cost.ts";
import { issueRunsDir } from "../../../kernel/retro-session.ts";
import { renderRunCostReport } from "../../../kernel/run-cost-markdown.ts";
import { DEFAULT_OUTPUT, type CliOutput } from "../../output.ts";
import { errorText, isHelp, issueNumber } from "../issue-args.ts";

const HELP = `Usage: patchmill cost --issue N [--json]
Print the run cost report of an issue: the session usage of its retained Run attempts, by phase and model. Markdown is the default. --json prints { issue, rows, total }.
Run it from the checkout that owns the runs folder. It fails while a Run attempt of the issue is active.`;

type Options = { repoRoot?: string; output?: CliOutput };

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

function parse(args: string[]): { issue: number; json: boolean } | string {
  let issue: number | undefined;
  let json = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--issue" && issue === undefined) {
      issue = issueNumber(args[++i]);
      if (issue === undefined)
        return "Use --issue N with a positive integer issue number.";
    } else if (arg === "--json" && !json) json = true;
    else return `Unexpected argument: ${arg}`;
  }
  if (issue === undefined) return "Missing --issue N.";
  return { issue, json };
}

export async function main(
  args: string[] = process.argv.slice(2),
  options: Options = {},
): Promise<number> {
  const output = options.output ?? DEFAULT_OUTPUT;
  if (isHelp(args)) {
    output.stdout(HELP);
    return 0;
  }
  const parsed = parse(args);
  if (typeof parsed === "string") {
    output.stderr(parsed);
    output.stderr(HELP);
    return 1;
  }
  const n = parsed.issue;
  try {
    const repoRoot = options.repoRoot ?? process.cwd();
    const config = await loadConfig(repoRoot);
    const issueDir = issueRunsDir(config, repoRoot, n);
    let report;
    try {
      report = (await exists(issueDir))
        ? await readIssueCostReport(issueDir)
        : undefined;
    } catch (error) {
      throw new Error(`cost report unavailable: ${errorText(error)}`, {
        cause: error,
      });
    }
    if (!report) {
      output.stderr(`Issue #${n} has no recorded session usage.`);
      if (parsed.json) output.stdout("null");
      return 0;
    }
    output.stdout(
      parsed.json
        ? JSON.stringify({ issue: n, ...report }, null, 2)
        : renderRunCostReport(report),
    );
    return 0;
  } catch (error) {
    output.stderr(`Issue #${n}: ${errorText(error)}`);
    return 1;
  }
}
