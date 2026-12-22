import { CommandFailedError, commandOutput } from "../process/command.ts";
import type {
  CommandResult,
  CommandRunner,
  CommandRunOptions,
} from "../process/command.ts";
import type {
  Host,
  HostCliCheck,
  Issue,
  IssueDependency,
  LabelDefinition,
  PullRequest,
  Repository,
  RepositorySetupHost,
  RepositoryTarget,
  SyncedComment,
} from "./types.ts";
import { homedir } from "node:os";
import { originRepository } from "./origin.ts";
import { redactLocalPaths } from "./public-text.ts";
import { parseGitHubOpenPullRequests } from "./github-open-pulls.ts";

type RawIssue = Omit<Issue, "labels" | "author" | "comments" | "state"> & {
  labels: { name: string }[];
  author: { login: string };
  state: string;
  comments?: {
    author: { login: string };
    body: string;
    createdAt: string;
    url?: string;
  }[];
};
type RawPullRequest = Pick<PullRequest, "number" | "url" | "body"> & {
  isDraft: boolean;
  headRefName: string;
  // gh reports null for both once the head repository is deleted.
  headRepository: { name: string } | null;
  headRepositoryOwner: { login: string } | null;
  baseRefName: string;
  state: string;
};
type RawRepository = {
  nameWithOwner: string;
  defaultBranchRef: { name: string };
};
const issueFields = "number,title,body,labels,state,url,author,createdAt";
function parseJson(stdout: string, label: string): unknown {
  try {
    return JSON.parse(stdout);
  } catch {
    throw new Error(`${label} returned invalid JSON`);
  }
}
const mapIssue = (raw: RawIssue): Issue => ({
  ...raw,
  labels: raw.labels.map((label) => label.name),
  author: raw.author.login,
  state: raw.state.toLowerCase() as Issue["state"],
  comments: (raw.comments ?? []).map((comment) => ({
    ...comment,
    author: comment.author.login,
  })),
});
type ApiIssue = Omit<RawIssue, "comments" | "body"> & {
  body: string | null;
  user: { login: string };
  html_url: string;
  created_at: string;
  pull_request?: unknown;
  repository_url?: string;
  /** `blocked_by` counts only open blockers; `total_blocked_by` counts all. */
  issue_dependencies_summary?: { blocked_by?: unknown } | null;
  /** Omitted when the issue has no parent. */
  parent_issue_url?: string | null;
  /** Present whenever the API reports sub-issue relations. */
  sub_issues_summary?: unknown;
};

/** The REST API path of a repository, lowercase: `/repos/owner/repo`. */
function apiRepositoryPath(url: string): string | undefined {
  try {
    return new URL(url).pathname
      .match(/^\/repos\/[^/]+\/[^/]+/)?.[0]
      ?.toLowerCase();
  } catch {
    return undefined;
  }
}

/** The listing fields that let selection skip per-issue host calls. */
function listedRelations(
  raw: ApiIssue,
): Pick<Issue, "openBlockerCount" | "parentNumber"> {
  const relations: Pick<Issue, "openBlockerCount" | "parentNumber"> = {};
  const blockedBy = raw.issue_dependencies_summary?.blocked_by;
  if (typeof blockedBy === "number" && Number.isSafeInteger(blockedBy))
    relations.openBlockerCount = blockedBy;
  if (
    raw.parent_issue_url === null ||
    (raw.parent_issue_url === undefined && raw.sub_issues_summary != null)
  )
    relations.parentNumber = null;
  else if (
    typeof raw.parent_issue_url === "string" &&
    typeof raw.repository_url === "string"
  ) {
    const own = apiRepositoryPath(raw.repository_url);
    const parent = raw.parent_issue_url.match(/\/issues\/(\d+)$/);
    if (own && parent)
      relations.parentNumber =
        apiRepositoryPath(raw.parent_issue_url) === own
          ? Number(parent[1])
          : null;
  }
  return relations;
}
/**
 * Maps REST issue list pages. `relations` adds the listed open-blocker count
 * and parent: only a live open-issue listing may set it. Stored copies, such
 * as issue sync rows, must not, because a blocker can reopen without the
 * blocked issue appearing in a later incremental listing.
 */
function mapApiIssues(
  stdout: string,
  { relations }: { relations: boolean },
): Issue[] {
  return (parseJson(stdout, "gh api issues") as ApiIssue[][])
    .flat()
    .filter((raw) => !raw.pull_request)
    .map((raw) => ({
      ...mapIssue({
        ...raw,
        // GitHub REST returns null for an empty description.
        body: raw.body ?? "",
        author: raw.user,
        comments: [],
        url: raw.html_url,
        createdAt: raw.created_at,
      }),
      ...(relations ? listedRelations(raw) : {}),
    }));
}
const mapPullRequest = (raw: RawPullRequest): PullRequest => ({
  number: raw.number,
  url: raw.url,
  state: raw.state.toLowerCase() as PullRequest["state"],
  draft: raw.isDraft,
  body: raw.body,
  headRepository:
    raw.headRepository && raw.headRepositoryOwner
      ? `${raw.headRepositoryOwner.login}/${raw.headRepository.name}`
      : null,
  headBranch: raw.headRefName,
  baseBranch: raw.baseRefName,
});
const mapRepository = (raw: RawRepository): Repository => {
  const slash = raw.nameWithOwner.indexOf("/");
  return {
    owner: raw.nameWithOwner.slice(0, slash),
    repo: raw.nameWithOwner.slice(slash + 1),
    defaultBranch: raw.defaultBranchRef.name,
  };
};

export class GitHubHost implements Host, RepositorySetupHost {
  readonly displayName = "GitHub (gh)";
  private readonly runner: CommandRunner;
  private readonly repoRoot: string;
  private readonly home: string;
  constructor(options: {
    runner: CommandRunner;
    repoRoot: string;
    /** The home directory that comments hide; the default is `os.homedir()`. */
    home?: string;
  }) {
    this.runner = options.runner;
    this.repoRoot = options.repoRoot;
    this.home = options.home ?? homedir();
  }
  private gh(args: string[], options: CommandRunOptions = {}) {
    return this.runner("gh", args, { ...options, cwd: this.repoRoot });
  }
  private async ghOk(args: string[], options?: CommandRunOptions) {
    const result = await this.gh(args, options);
    if (result.code !== 0) throw new CommandFailedError("gh", args, result);
    return result;
  }
  async checkCli(): Promise<HostCliCheck> {
    const fail = (label: string, result: CommandResult): HostCliCheck => ({
      ok: false,
      message: `${label} failed: ${commandOutput(result)}`,
    });
    const version = await this.gh(["--version"]);
    if (version.code !== 0) return fail("gh --version", version);
    // `gh auth status` and `gh api user` both need a user; App tokens have none.
    const user = await this.gh(["api", "user", "--jq", ".login"]);
    if (user.code === 0) {
      const login = user.stdout.trim();
      return { ok: true, message: `gh authenticated as ${login}`, login };
    }
    // Only GitHub App installation tokens may list installation repositories.
    const installation = await this.gh([
      "api",
      "installation/repositories",
      "--jq",
      ".total_count",
    ]);
    if (installation.code === 0)
      return {
        ok: true,
        message:
          "gh authenticated with a GitHub App installation token; trusted comment authors come from host.login and host.trustedAuthors",
      };
    return {
      ok: false,
      message: `No usable GitHub token: gh api user failed: ${commandOutput(user)}; gh api installation/repositories failed: ${commandOutput(installation)}. With a GitHub App installation token, trusted comment authors come only from host.login and host.trustedAuthors.`,
    };
  }
  async repository(): Promise<Repository> {
    const result = await this.ghOk([
      "repo",
      "view",
      "--json",
      "nameWithOwner,defaultBranchRef",
    ]);
    return mapRepository(
      parseJson(result.stdout, "gh repo view") as RawRepository,
    );
  }
  async listOpenIssues(): Promise<Issue[]> {
    const result = await this.ghOk([
      "api",
      "--paginate",
      "--slurp",
      "repos/{owner}/{repo}/issues?state=open&per_page=100",
    ]);
    return mapApiIssues(result.stdout, { relations: true });
  }

  async listIssuesSince(since?: string): Promise<Issue[]> {
    const result = await this.ghOk([
      "api",
      "--paginate",
      "--slurp",
      "repos/{owner}/{repo}/issues?state=all&per_page=100" +
        (since ? `&since=${encodeURIComponent(since)}` : ""),
    ]);
    return mapApiIssues(result.stdout, { relations: false });
  }

  async listCommentsSince(since?: string): Promise<SyncedComment[]> {
    const result = await this.ghOk([
      "api",
      "--paginate",
      "--slurp",
      "repos/{owner}/{repo}/issues/comments?per_page=100" +
        (since ? `&since=${encodeURIComponent(since)}` : ""),
    ]);
    const pages = parseJson(result.stdout, "gh api comments") as {
      issue_url: string;
      html_url: string;
      user: { login: string };
      body: string;
      created_at: string;
    }[][];
    return pages.flat().map((raw) => {
      const match = raw.issue_url.match(/\/issues\/(\d+)$/);
      if (!match) throw new Error("invalid comment");
      return {
        issue: Number(match[1]),
        url: raw.html_url,
        author: raw.user.login,
        body: raw.body,
        createdAt: raw.created_at,
      };
    });
  }

  async viewIssue(n: number): Promise<Issue> {
    const result = await this.ghOk([
      "issue",
      "view",
      String(n),
      "--json",
      `${issueFields},comments`,
    ]);
    return mapIssue(parseJson(result.stdout, "gh issue view") as RawIssue);
  }
  async parentIssue(issue: Issue): Promise<number | undefined> {
    const repository = (url: string) => {
      try {
        const path = new URL(url).pathname.match(
          /^\/([^/]+)\/([^/]+)\/issues\/\d+$/,
        );
        return path ? `${path[1]}/${path[2]}`.toLowerCase() : undefined;
      } catch {
        return undefined;
      }
    };
    if (issue.parentNumber !== undefined)
      return issue.parentNumber ?? undefined;
    const ownRepository = repository(issue.url);
    if (!ownRepository) throw new Error("Issue URL is not an issue URL");
    const args = [
      "api",
      "--include",
      `repos/{owner}/{repo}/issues/${issue.number}/parent`,
    ];
    const result = await this.gh(args);
    const response = result.stdout.match(
      /^HTTP\/[\d.]+ (\d+)[^\n]*\n[\s\S]*?\r?\n\r?\n([\s\S]*)$/,
    );
    if (result.code !== 0) {
      if (
        result.code === 1 &&
        response?.[1] === "404" &&
        (
          parseJson(response[2]!, "gh api parent") as {
            message?: string;
          } | null
        )?.message === "No parent issue found"
      )
        return undefined;
      throw new CommandFailedError("gh", args, result);
    }
    if (!response)
      throw new Error("gh api parent returned an invalid HTTP response");
    const raw = parseJson(response[2]!, "gh api parent") as {
      number?: number;
      html_url?: string;
    } | null;
    const parentRepository =
      typeof raw?.html_url === "string" ? repository(raw.html_url) : undefined;
    if (
      !raw ||
      !Number.isSafeInteger(raw.number) ||
      raw.number! <= 0 ||
      !parentRepository
    )
      throw new Error("gh api parent returned an invalid parent");
    return ownRepository === parentRepository ? raw.number : undefined;
  }
  async listIssueDependencies(n: number): Promise<IssueDependency[]> {
    const result = await this.ghOk([
      "api",
      "--paginate",
      "--slurp",
      `repos/{owner}/{repo}/issues/${n}/dependencies/blocked_by?per_page=100`,
    ]);
    const pages = parseJson(result.stdout, "gh api dependencies");
    if (!Array.isArray(pages) || !pages.every(Array.isArray))
      throw new Error("gh api dependencies returned invalid pages");
    return pages.flat().map((raw) => {
      const path =
        typeof raw?.repository_url === "string"
          ? new URL(raw.repository_url).pathname.match(
              /\/repos\/([^/\s]+)\/([^/\s]+)$/,
            )
          : null;
      if (
        !Number.isSafeInteger(raw?.number) ||
        raw.number <= 0 ||
        (raw.state !== "open" && raw.state !== "closed") ||
        !path
      )
        throw new Error("gh api dependencies returned an invalid dependency");
      return {
        repository: `${path[1]}/${path[2]}`,
        number: raw.number,
        state: raw.state,
      };
    });
  }
  async addIssueDependency(n: number, blocker: number): Promise<void> {
    const result = await this.ghOk([
      "api",
      `repos/{owner}/{repo}/issues/${blocker}`,
    ]);
    const raw = parseJson(result.stdout, "gh api blocker") as {
      id?: number;
    } | null;
    if (
      !raw ||
      typeof raw.id !== "number" ||
      !Number.isSafeInteger(raw.id) ||
      raw.id <= 0
    )
      throw new Error(`Issue #${blocker} has no valid database id`);
    await this.ghOk([
      "api",
      "--method",
      "POST",
      `repos/{owner}/{repo}/issues/${n}/dependencies/blocked_by`,
      "-F",
      `issue_id=${raw.id}`,
    ]);
  }
  async listLabels(target?: RepositoryTarget): Promise<string[]> {
    const result = await this.ghOk([
      "label",
      "list",
      "--limit",
      "200",
      "--json",
      "name",
      ...(target ? ["--repo", target.slug] : []),
    ]);
    return (
      parseJson(result.stdout, "gh label list") as { name: string }[]
    ).map((label) => label.name);
  }
  async createLabel(
    first: LabelDefinition | RepositoryTarget,
    second?: LabelDefinition,
  ): Promise<void> {
    const label = second ?? (first as LabelDefinition);
    await this.ghOk([
      "label",
      "create",
      label.name,
      "--color",
      label.color.replace(/^#/, ""),
      "--description",
      label.description,
      ...(second ? ["--repo", (first as RepositoryTarget).slug] : []),
    ]);
  }
  async setLabels(n: number, add: string[], remove: string[]): Promise<void> {
    if (!add.length && !remove.length) return;
    await this.ghOk([
      "issue",
      "edit",
      String(n),
      ...(add.length ? ["--add-label", add.join(",")] : []),
      ...(remove.length ? ["--remove-label", remove.join(",")] : []),
    ]);
  }
  private publicText(body: string): string {
    return redactLocalPaths(body, { repoRoot: this.repoRoot, home: this.home });
  }
  async commentIssue(n: number, body: string): Promise<string> {
    const result = await this.ghOk(
      [
        "api",
        "--method",
        "POST",
        `repos/{owner}/{repo}/issues/${n}/comments`,
        "--input",
        "-",
      ],
      { stdin: JSON.stringify({ body: this.publicText(body) }) },
    );
    const raw = parseJson(result.stdout, "gh api comment") as {
      html_url?: unknown;
    } | null;
    if (typeof raw?.html_url !== "string" || !raw.html_url.trim())
      throw new Error("gh api comment returned no html_url");
    return raw.html_url;
  }
  async updatePullRequestBody(n: number, body: string): Promise<void> {
    await this.ghOk(["pr", "edit", String(n), "--body-file", "-"], {
      stdin: body,
    });
  }
  async markPullRequestReady(n: number): Promise<void> {
    await this.ghOk(["pr", "ready", String(n)]);
  }
  async pushRepository(): Promise<string> {
    return originRepository(this.runner, this.repoRoot);
  }
  async listOpenPullRequests(): Promise<PullRequest[]> {
    const result = await this.ghOk([
      "api",
      "--paginate",
      "--slurp",
      "repos/{owner}/{repo}/pulls?state=open&per_page=100",
    ]);
    return parseGitHubOpenPullRequests(result.stdout);
  }
  async listPullRequests(branch: string): Promise<PullRequest[]> {
    // --head cannot name a fork, so same-named branches from every fork appear.
    const result = await this.ghOk([
      "pr",
      "list",
      "--head",
      branch,
      "--state",
      "all",
      "--limit",
      "100",
      "--json",
      "number,url,state,isDraft,body,headRefName,headRepository,headRepositoryOwner,baseRefName",
    ]);
    return (parseJson(result.stdout, "gh pr list") as RawPullRequest[])
      .filter((entry) => entry.headRefName === branch)
      .map(mapPullRequest);
  }
  async getRepository(
    target: RepositoryTarget,
  ): Promise<{ publicUrl: string; gitRemoteUrl: string } | undefined> {
    const args = ["repo", "view", target.slug, "--json", "url,sshUrl"];
    const result = await this.gh(args);
    if (result.code !== 0) {
      if (
        /Could not resolve to a Repository|Not Found|repository not found/i.test(
          `${result.stderr}\n${result.stdout}`,
        )
      )
        return undefined;
      throw new CommandFailedError("gh", args, result);
    }
    const raw = parseJson(result.stdout, "gh repo view") as {
      url: string;
      sshUrl: string;
    };
    return { publicUrl: raw.url, gitRemoteUrl: raw.sshUrl };
  }
  async createPublicRepo(target: RepositoryTarget): Promise<void> {
    await this.ghOk(["repo", "create", target.slug, "--public"]);
  }
  async deleteRepo(target: RepositoryTarget): Promise<void> {
    await this.ghOk(["repo", "delete", target.slug, "--yes"]);
  }
  cloneCommand(target: RepositoryTarget): string {
    return `gh repo clone ${target.slug}`;
  }
  async createIssue(
    target: RepositoryTarget,
    issue: { title: string; body: string; labels: string[] },
  ): Promise<void> {
    await this.ghOk([
      "issue",
      "create",
      "--repo",
      target.slug,
      "--title",
      issue.title,
      "--body",
      issue.body,
      ...(issue.labels.length ? ["--label", issue.labels.join(",")] : []),
    ]);
  }
}
