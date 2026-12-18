import type {
  CommandResult,
  CommandRunner,
  CommandRunOptions,
} from "../src/process/command.ts";

export type FakeGhIssue = {
  number: number;
  title: string;
  labels: string[];
  state?: "OPEN" | "CLOSED";
  /** The web URL; defaults to an issue URL. */
  url?: string;
};

/**
 * A `gh` runner over in-memory issues for the commands that the GitHub host
 * runs in labels mode: issue view and edit, the open issue list, the label
 * list, and issue comments. It records every call with its stdin.
 */
export function fakeGhIssues(
  issues: FakeGhIssue[],
  existingLabels: string[] = [],
) {
  const calls: { args: string[]; stdin?: string }[] = [];
  const failures = new Set<"view" | "edit" | "comment" | "list">();
  const ok = (stdout = ""): CommandResult => ({ code: 0, stdout, stderr: "" });
  const fail = (what: string): CommandResult => ({
    code: 1,
    stdout: "",
    stderr: `fake ${what} failure`,
  });
  const url = (issue: FakeGhIssue) =>
    issue.url ?? `https://github.com/owner/repo/issues/${issue.number}`;
  const runner: CommandRunner = async (
    command: string,
    args: string[],
    options: CommandRunOptions = {},
  ) => {
    if (command !== "gh") throw new Error(`Unexpected command: ${command}`);
    calls.push({
      args,
      ...(options.stdin !== undefined ? { stdin: String(options.stdin) } : {}),
    });
    const line = args.join(" ");
    if (line === "repo view --json nameWithOwner,defaultBranchRef")
      return ok(
        JSON.stringify({
          nameWithOwner: "owner/repo",
          defaultBranchRef: { name: "main" },
        }),
      );
    if (line === "label list --limit 200 --json name")
      return ok(JSON.stringify(existingLabels.map((name) => ({ name }))));
    if (line.startsWith("label create ")) {
      existingLabels.push(args[2]!);
      return ok();
    }
    if (
      line ===
      "api --paginate --slurp repos/{owner}/{repo}/issues?state=open&per_page=100"
    ) {
      if (failures.has("list")) return fail("list");
      return ok(
        JSON.stringify([
          issues
            .filter((issue) => (issue.state ?? "OPEN") === "OPEN")
            .map((issue) => ({
              number: issue.number,
              title: issue.title,
              body: "",
              labels: issue.labels.map((name) => ({ name })),
              state: "open",
              user: { login: "owner" },
              html_url: url(issue),
              created_at: "2026-11-01T00:00:00Z",
            })),
        ]),
      );
    }
    const find = (n: string) =>
      issues.find((issue) => String(issue.number) === n);
    if (args[0] === "issue" && args[1] === "view") {
      const issue = find(args[2]!);
      if (failures.has("view") || !issue) return fail("view");
      return ok(
        JSON.stringify({
          number: issue.number,
          title: issue.title,
          body: "",
          labels: issue.labels.map((name) => ({ name })),
          state: issue.state ?? "OPEN",
          url: url(issue),
          author: { login: "owner" },
          createdAt: "2026-11-01T00:00:00Z",
          comments: [],
        }),
      );
    }
    if (args[0] === "issue" && args[1] === "edit") {
      const issue = find(args[2]!);
      if (failures.has("edit") || !issue) return fail("edit");
      const values = (flag: string) => {
        const at = args.indexOf(flag);
        return at < 0 ? [] : args[at + 1]!.split(",");
      };
      const remove = values("--remove-label");
      issue.labels = [
        ...issue.labels.filter((label) => !remove.includes(label)),
        ...values("--add-label"),
      ];
      return ok();
    }
    const comment =
      /^api --method POST repos\/\{owner\}\/\{repo\}\/issues\/(\d+)\/comments --input -$/.exec(
        line,
      );
    if (comment) {
      if (failures.has("comment")) return fail("comment");
      return ok(JSON.stringify({ html_url: "https://example.invalid/c/1" }));
    }
    throw new Error(`Unexpected gh call: ${line}`);
  };
  return { runner, calls, failures, issues };
}
