import { CommandFailedError, commandOutput } from "../process/command.ts";
import type { CommandRunner } from "../process/command.ts";
import type {
  Host,
  HostCliCheck,
  Issue,
  IssueComment,
  IssueDependency,
  LabelDefinition,
  PullRequest,
  RepositorySetupHost,
  RepositoryTarget,
  SyncedComment,
} from "./types.ts";
import { homedir } from "node:os";
import { listedCommentCount } from "./comment-count.ts";
import { labelColors } from "./label-colors.ts";
import { listedMilestone } from "./milestone.ts";
import { originRepository } from "./origin.ts";
import { redactLocalPaths } from "./public-text.ts";

type RawIssue = {
  number: number;
  title: string;
  body: string | null;
  state: "open" | "closed";
  html_url: string;
  // Null once the account is deleted.
  user: { login: string } | null;
  created_at: string;
  labels: { name: string; color?: unknown }[];
  /** The number of comments. */
  comments?: unknown;
  milestone?: unknown;
  pull_request?: unknown;
};
type RawComment = {
  html_url: string;
  issue_url: string;
  user: { login: string } | null;
  body: string;
  created_at: string;
};
type RawPull = {
  number: number;
  html_url: string;
  state: string;
  merged: boolean;
  draft?: boolean;
  title: string;
  body: string | null;
  head: {
    ref: string;
    /** The branch name; Forgejo keeps it here after it deletes the branch. */
    label?: string;
    repo: { full_name: string } | null;
  };
  base: { ref: string };
};
function json<T>(stdout: string): T {
  try {
    return JSON.parse(stdout) as T;
  } catch {
    throw new Error("tea returned invalid JSON");
  }
}
function mapIssue(raw: RawIssue, comments: IssueComment[] = []): Issue {
  return {
    number: raw.number,
    title: raw.title,
    body: raw.body ?? "",
    state: raw.state,
    url: raw.html_url,
    author: raw.user?.login ?? "",
    createdAt: raw.created_at,
    labels: raw.labels.map((label) => label.name),
    comments,
  };
}
/**
 * Forgejo reports `head.ref` as `refs/pull/N/head` once the head branch is
 * deleted; the branch name survives in `head.label`. Git branch names cannot
 * contain ":", so an "owner:" prefix is safe to drop.
 */
function headBranch(head: RawPull["head"]): string {
  if (!head.ref.startsWith("refs/pull/")) return head.ref;
  const label = head.label?.slice(head.label.lastIndexOf(":") + 1);
  return label ? label : head.ref;
}
/** The work-in-progress title prefix that makes a Forgejo pull request a draft. */
const DRAFT_PREFIX = /^(?:\[?(?:draft|wip)\]?\s*[:\-\s])/i;
function mapPull(raw: RawPull): PullRequest {
  return {
    number: raw.number,
    url: raw.html_url,
    state: raw.merged ? "merged" : raw.state === "open" ? "open" : "closed",
    draft: raw.draft === true || DRAFT_PREFIX.test(raw.title),
    body: raw.body ?? "",
    headRepository: raw.head.repo?.full_name ?? null,
    headBranch: headBranch(raw.head),
    baseBranch: raw.base.ref,
  };
}

/** Translate the Host boundary into tea's repository-scoped and unscoped commands. */
export class ForgejoHost implements Host, RepositorySetupHost {
  readonly displayName = "Forgejo (tea)";
  private readonly runner: CommandRunner;
  private readonly repoRoot: string;
  private readonly login: string;
  private readonly home: string;
  constructor(options: {
    runner: CommandRunner;
    repoRoot: string;
    login: string;
    /** The home directory that comments hide; the default is `os.homedir()`. */
    home?: string;
  }) {
    this.runner = options.runner;
    this.repoRoot = options.repoRoot;
    this.home = options.home ?? homedir();
    this.login = options.login;
  }
  private async run(args: string[], withLogin = true) {
    const argv = [
      ...args,
      ...(withLogin && this.login ? ["--login", this.login] : []),
    ];
    const result = await this.runner("tea", argv, { cwd: this.repoRoot });
    if (result.code !== 0) throw new CommandFailedError("tea", argv, result);
    return result;
  }
  private async slug(target?: RepositoryTarget): Promise<string> {
    return target?.slug ?? originRepository(this.runner, this.repoRoot);
  }
  private async scoped(args: string[], target?: RepositoryTarget) {
    return this.run([...args, "--repo", await this.slug(target)]);
  }
  private async api<T>(endpoint: string): Promise<T> {
    return json<T>((await this.scoped(["api", endpoint])).stdout);
  }
  private async pages<T>(endpoint: string): Promise<T[]> {
    const entries: T[] = [];
    for (let page = 1; ; page++) {
      const batch = await this.api<T[]>(
        `${endpoint}${endpoint.includes("?") ? "&" : "?"}page=${page}&limit=50`,
      );
      if (!Array.isArray(batch))
        throw new Error("tea returned a non-array JSON payload");
      entries.push(...batch);
      if (batch.length < 50) return entries;
    }
  }
  async checkCli(): Promise<HostCliCheck> {
    try {
      await this.run(["--help"], false);
      const entries = json<
        { name: string; user: string; default: boolean | string }[]
      >((await this.run(["logins", "list", "--output", "json"], false)).stdout);
      const selected = entries.find((entry) =>
        this.login
          ? entry.name === this.login
          : entry.default === true || entry.default === "true",
      );
      if (!selected?.user?.trim())
        return {
          ok: false,
          message: `No configured tea login: ${this.login || "default"}`,
        };
      const login = selected.user.trim();
      return { ok: true, message: `tea authenticated as ${login}`, login };
    } catch (error) {
      return {
        ok: false,
        message:
          error instanceof CommandFailedError
            ? commandOutput(error.result)
            : String(error),
      };
    }
  }
  async repository() {
    const slug = await this.slug();
    const raw = await this.api<{ default_branch: string }>(
      "/repos/{owner}/{repo}",
    );
    const [owner, repo] = slug.split("/") as [string, string];
    return { owner, repo, defaultBranch: raw.default_branch };
  }
  async listOpenIssues(): Promise<Issue[]> {
    return (
      await this.pages<RawIssue>("/repos/{owner}/{repo}/issues?state=open")
    )
      .filter((raw) => !raw.pull_request)
      .map((raw) => ({
        ...mapIssue(raw),
        ...labelColors(raw.labels),
        ...listedCommentCount(raw.comments),
        ...listedMilestone(raw.milestone),
      }));
  }
  async listIssuesSince(since?: string): Promise<Issue[]> {
    return (
      await this.pages<RawIssue>(
        "/repos/{owner}/{repo}/issues?state=all&type=issues" +
          (since ? `&since=${encodeURIComponent(since)}` : ""),
      )
    )
      .filter((raw) => !raw.pull_request)
      .map((raw) => mapIssue(raw));
  }
  async listCommentsSince(since?: string): Promise<SyncedComment[]> {
    const comments = await this.pages<RawComment>(
      "/repos/{owner}/{repo}/issues/comments" +
        (since ? `?since=${encodeURIComponent(since)}` : ""),
    );
    return comments.map((raw) => {
      const match = raw.issue_url.match(/\/issues\/(\d+)$/);
      if (!match) throw new Error("invalid comment");
      return {
        issue: Number(match[1]),
        url: raw.html_url,
        author: raw.user?.login ?? "",
        body: raw.body,
        createdAt: raw.created_at,
      };
    });
  }
  async viewIssue(n: number): Promise<Issue> {
    const raw = await this.api<RawIssue>(`/repos/{owner}/{repo}/issues/${n}`);
    const comments = await this.pages<RawComment>(
      `/repos/{owner}/{repo}/issues/${n}/comments`,
    );
    return mapIssue(
      raw,
      comments.map((comment) => ({
        author: comment.user?.login ?? "",
        body: comment.body,
        createdAt: comment.created_at,
        url: comment.html_url,
      })),
    );
  }
  async parentIssue(issue: Issue): Promise<number | undefined> {
    const firstLine = issue.body.trimStart().split(/\r?\n/, 1)[0]!;
    const match = firstLine.match(/^Part of #(\d+)\b/);
    if (!match) return undefined;
    const parent = Number(match[1]);
    return Number.isSafeInteger(parent) && parent > 0 && parent !== issue.number
      ? parent
      : undefined;
  }
  async listIssueDependencies(n: number): Promise<IssueDependency[]> {
    const entries = await this.pages<{
      number: number;
      state: Issue["state"];
      repository?: { full_name?: string };
    }>(`/repos/{owner}/{repo}/issues/${n}/dependencies`);
    return entries.map((raw) => {
      const repository = raw?.repository?.full_name;
      if (
        !Number.isSafeInteger(raw?.number) ||
        raw.number <= 0 ||
        (raw.state !== "open" && raw.state !== "closed") ||
        typeof repository !== "string" ||
        !/^[^/\s]+\/[^/\s]+$/.test(repository)
      )
        throw new Error("tea returned an invalid dependency");
      return { repository, number: raw.number, state: raw.state };
    });
  }
  async addIssueDependency(n: number, blocker: number): Promise<void> {
    const [owner, repo] = (await this.slug()).split("/");
    await this.scoped([
      "api",
      `/repos/{owner}/{repo}/issues/${n}/dependencies`,
      "--method",
      "POST",
      "-d",
      JSON.stringify({ owner, repo, index: blocker }),
    ]);
  }
  async listLabels(target?: RepositoryTarget): Promise<string[]> {
    const result = await this.scoped(
      ["labels", "list", "--limit", "1000", "--output", "json"],
      target,
    );
    return json<{ name: string }[]>(result.stdout).map((label) => label.name);
  }
  async createLabel(
    first: RepositoryTarget | LabelDefinition,
    second?: LabelDefinition,
  ): Promise<void> {
    const label = second ?? (first as LabelDefinition);
    await this.scoped(
      [
        "labels",
        "create",
        "--name",
        label.name,
        "--color",
        label.color,
        "--description",
        label.description,
      ],
      second ? (first as RepositoryTarget) : undefined,
    );
  }
  async setLabels(n: number, add: string[], remove: string[]): Promise<void> {
    // tea has no atomic swap. Adding first means a failure never leaves the
    // issue without a workflow label.
    const stale = remove.filter((name) => !add.includes(name));
    if (add.length)
      await this.scoped([
        "issues",
        "edit",
        String(n),
        "--add-labels",
        add.join(","),
      ]);
    if (!stale.length) return;
    try {
      await this.scoped([
        "issues",
        "edit",
        String(n),
        "--remove-labels",
        stale.join(","),
      ]);
    } catch (error) {
      if (!add.length) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Issue #${n}: added ${add.join(", ")} but could not remove ${stale.join(", ")}: ${reason}`,
        { cause: error },
      );
    }
  }
  async commentIssue(n: number, body: string): Promise<string> {
    const result = await this.scoped([
      "api",
      `/repos/{owner}/{repo}/issues/${n}/comments`,
      "--method",
      "POST",
      "-d",
      JSON.stringify({
        body: redactLocalPaths(body, {
          repoRoot: this.repoRoot,
          home: this.home,
        }),
      }),
    ]);
    const raw = json<{ html_url?: unknown } | null>(result.stdout);
    if (typeof raw?.html_url !== "string" || !raw.html_url.trim())
      throw new Error("tea api comment returned no html_url");
    return raw.html_url;
  }
  async updatePullRequestBody(n: number, body: string): Promise<void> {
    await this.scoped([
      "api",
      `/repos/{owner}/{repo}/pulls/${n}`,
      "--method",
      "PATCH",
      "--field",
      `body=${body}`,
    ]);
  }
  async markPullRequestReady(n: number): Promise<void> {
    const path = `/repos/{owner}/{repo}/pulls/${n}`;
    const raw = json<Pick<RawPull, "title" | "draft">>(
      (await this.scoped(["api", path])).stdout,
    );
    const title = raw.title.replace(DRAFT_PREFIX, "").trimStart();
    if (title === raw.title) {
      if (raw.draft === true)
        throw new Error(
          `Pull request #${n} is a draft, but its title has no known work-in-progress prefix.`,
        );
      return;
    }
    await this.scoped([
      "api",
      path,
      "--method",
      "PATCH",
      "-d",
      JSON.stringify({ title }),
    ]);
  }
  async pushRepository(): Promise<string> {
    return originRepository(this.runner, this.repoRoot);
  }
  async listOpenPullRequests(): Promise<PullRequest[]> {
    return (
      await this.pages<RawPull>("/repos/{owner}/{repo}/pulls?state=open")
    ).map(mapPull);
  }
  async listPullRequests(branch: string): Promise<PullRequest[]> {
    return (await this.pages<RawPull>("/repos/{owner}/{repo}/pulls?state=all"))
      .map(mapPull)
      .filter((pr) => pr.headBranch === branch);
  }
  async getRepository(
    target: RepositoryTarget,
  ): Promise<{ publicUrl: string; gitRemoteUrl: string } | undefined> {
    for (let page = 1; ; page++) {
      const result = await this.run([
        "repos",
        "search",
        target.repo,
        "--owner",
        target.owner,
        "--fields",
        "owner,name,ssh,url",
        "--page",
        String(page),
        "--limit",
        "50",
        "--output",
        "json",
      ]);
      const entries = json<
        {
          owner: string | { login: string };
          name: string;
          url: string;
          ssh: string;
        }[]
      >(result.stdout);
      if (!Array.isArray(entries))
        throw new Error("tea repos search returned a non-array JSON payload");
      const found = entries.find(
        (entry) =>
          (typeof entry.owner === "string"
            ? entry.owner
            : entry.owner.login) === target.owner && entry.name === target.repo,
      );
      if (found) {
        if (typeof found.url !== "string" || typeof found.ssh !== "string")
          throw new Error("tea repos search did not return repository URLs");
        return { publicUrl: found.url, gitRemoteUrl: found.ssh };
      }
      if (entries.length < 50) return undefined;
    }
  }
  async createPublicRepo(target: RepositoryTarget): Promise<void> {
    await this.run([
      "repos",
      "create",
      "--name",
      target.repo,
      "--owner",
      target.owner,
      "--output",
      "json",
    ]);
  }
  async deleteRepo(target: RepositoryTarget): Promise<void> {
    await this.run([
      "repos",
      "delete",
      "--name",
      target.repo,
      "--owner",
      target.owner,
      "--force",
    ]);
  }
  cloneCommand(target: RepositoryTarget): string {
    const login = this.login
      ? ` --login '${this.login.replaceAll("'", "'\"'\"'")}'`
      : "";
    return `tea clone${login} ${target.slug}`;
  }
  async createIssue(
    target: RepositoryTarget,
    issue: { title: string; body: string; labels: string[] },
  ): Promise<void> {
    await this.scoped(
      [
        "issues",
        "create",
        "--title",
        issue.title,
        "--description",
        issue.body,
        ...(issue.labels.length ? ["--labels", issue.labels.join(",")] : []),
      ],
      target,
    );
  }
}
