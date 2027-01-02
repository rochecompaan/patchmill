export type HostProviderId = "github-gh" | "forgejo-tea";
export type IssueComment = {
  author: string;
  body: string;
  createdAt: string;
  url?: string;
};
export type SyncedComment = IssueComment & { issue: number; url: string };
export type Milestone = {
  title: string;
  state: "open" | "closed";
  dueOn: string | null;
  /** Closed issues, when the host reports them. */
  closedIssues?: number;
};
export type Issue = {
  number: number;
  title: string;
  body: string;
  labels: string[];
  state: "open" | "closed";
  url: string;
  author: string;
  createdAt: string;
  comments: IssueComment[];
  /**
   * The number of open issues that block this issue, when a batch listing
   * reports it. Absent when the host does not report it; read
   * `listIssueDependencies` then.
   */
  openBlockerCount?: number;
  /**
   * Label name to `#rrggbb`, from the open issue listing only. Absent when no
   * label has a valid colour.
   */
  labelColors?: Readonly<Record<string, string>>;
  /**
   * How many comments the host lists, for the live board only: `comments` is
   * empty in a listing. Absent when the host does not report it.
   */
  commentCount?: number;
  /**
   * From the open issue listing only. Null means that the issue has no
   * milestone. Absent means that the source does not report it.
   */
  milestone?: Milestone | null;
};
export type IssueDependency = {
  repository: string;
  number: number;
  state: Issue["state"];
};
export type PullRequest = {
  number: number;
  url: string;
  state: "open" | "merged" | "closed";
  draft: boolean;
  body: string;
  /** owner/repo the head branch lives in; null once that repository is deleted. */
  headRepository: string | null;
  headBranch: string;
  baseBranch: string;
};
export type LabelDefinition = {
  name: string;
  color: string;
  description: string;
};
export type HostCliCheck = { ok: boolean; message: string; login?: string };
export type Repository = { owner: string; repo: string; defaultBranch: string };
export interface Host {
  checkCli(): Promise<HostCliCheck>;
  repository(): Promise<Repository>;
  listOpenIssues(): Promise<Issue[]>; // comments may be empty
  listOpenPullRequests(): Promise<PullRequest[]>;
  listIssuesSince(since?: string): Promise<Issue[]>;
  listCommentsSince(since?: string): Promise<SyncedComment[]>;
  viewIssue(n: number): Promise<Issue>; // comments populated
  /** Same-repository parent issue number, or undefined when there is none. */
  parentIssue(issue: Issue): Promise<number | undefined>;
  listIssueDependencies(n: number): Promise<IssueDependency[]>;
  addIssueDependency(n: number, blocker: number): Promise<void>;
  listLabels(): Promise<string[]>;
  createLabel(label: LabelDefinition): Promise<void>;
  setLabels(n: number, add: string[], remove: string[]): Promise<void>;
  /**
   * Posts a comment and returns its URL. An adapter removes the repository
   * root and the home directory from `body` with `redactLocalPaths` before it
   * posts the comment.
   */
  commentIssue(n: number, body: string): Promise<string>;
  /** owner/repo that origin points at, where issue branches are pushed. */
  pushRepository(): Promise<string>;
  /**
   * Pull requests into this repository whose head branch is named `branch`,
   * from any head repository. The branch can be deleted; `headBranch` is then
   * still its original name. Use the kernel's findPullRequest to pick one.
   */
  listPullRequests(branch: string): Promise<PullRequest[]>;
  updatePullRequestBody(n: number, body: string): Promise<void>;
  /** Take pull request `n` out of draft, so that it is ready for review. */
  markPullRequestReady(n: number): Promise<void>;
}
export type RepositoryTarget = { owner: string; repo: string; slug: string };
export interface RepositorySetupHost {
  displayName: string;
  checkCli(): Promise<HostCliCheck>;
  getRepository(
    target: RepositoryTarget,
  ): Promise<{ publicUrl: string; gitRemoteUrl: string } | undefined>;
  createPublicRepo(target: RepositoryTarget): Promise<void>;
  deleteRepo(target: RepositoryTarget): Promise<void>;
  cloneCommand(target: RepositoryTarget): string;
  listLabels(target: RepositoryTarget): Promise<string[]>;
  createLabel(target: RepositoryTarget, label: LabelDefinition): Promise<void>;
  createIssue(
    target: RepositoryTarget,
    issue: { title: string; body: string; labels: string[] },
  ): Promise<void>;
}
