import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import { join, resolve } from "node:path";
import type { PatchmillConfig } from "../config/config.ts";
import type { Host, Issue, PullRequest } from "../host/types.ts";
import { probeIssueLock } from "../kernel/lock.ts";
import type { CommandRunner } from "../process/command.ts";
import { stateDir, StateStore } from "../state/store.ts";
import type { WorkflowStatus } from "../kernel/workflow-state.ts";
import { createHostBoardCache } from "./host-board-cache.ts";
import {
  emptyObservation,
  readIssueObservation,
  readWorkflowRoles,
} from "./file-run-observations.ts";
import {
  associatePullRequests,
  projectBoardIssue,
} from "./board-projection.ts";
import { createDocumentLinkReader } from "./document-links.ts";
import {
  createDocumentCache,
  createIssueDocumentReader,
  issueRefsFingerprint,
} from "./issue-documents.ts";
import type {
  Artifact,
  DocumentLink,
  IssueDetail,
  IssueSummary,
  LiveSession,
  Repository,
} from "./api-types.ts";
import type { SessionHub } from "./session/types.ts";
import { readIssueDetail } from "./file-issue-detail.ts";
import { issueTextResponse, type IssueText } from "./issue-text.ts";
import { createIssueTextCache } from "./issue-text-cache.ts";
import type { RunDataSource, RunDataSnapshot } from "./run-data.ts";
import { createIssueFeed, type FeedClock } from "./issue-feed.ts";
import { issueFingerprint } from "./run-fingerprint.ts";

export type BoardRepository = {
  repository: Repository;
  baseBranch: string;
  pushRepository: { slug: string; url: string };
};
/** Where the board reads issues, pull requests, and workflow status. */
export type BoardState = {
  read(): Promise<{
    issues: readonly Issue[];
    pullRequests: readonly PullRequest[];
    syncedAt: string | null;
  }>;
  roles(issue: Issue): Promise<readonly WorkflowStatus[]>;
  /** Changes when anything the board shows for this issue changes. */
  fingerprint(issue: number): Promise<string>;
  /** One issue as the board has it, without the work for the others. */
  issue(number: number): Promise<Issue | null>;
  /** The issue with its comments. The board and the feed never need it. */
  issueText(issue: Issue): Promise<IssueText | null>;
  /** False when there are no run files to read, as in control-plane mode. */
  readonly readsRunFiles: boolean;
  checkRepository(): Promise<void>;
};

/** Today's board state: the host board cache, labels or local state, and run files. */
export function createFileBoardState(input: {
  repoRoot: string;
  config: PatchmillConfig;
  host: Pick<Host, "listOpenIssues" | "listOpenPullRequests" | "viewIssue">;
  metadata: BoardRepository;
  now: () => Date;
  warn: (message: string) => void;
}): BoardState {
  const { config, metadata, repoRoot, warn } = input;
  const cache = createHostBoardCache(input);
  const texts = createIssueTextCache(input);
  const store = new StateStore(stateDir(repoRoot), () =>
    warn("Could not read optional local workflow data."),
  );
  return {
    read: () => cache.read(),
    roles: (issue) => readWorkflowRoles(issue, { config, store }),
    fingerprint: (issue) => issueFingerprint({ ...input, issue }),
    issue: async (number) =>
      (await cache.read()).issues.find((issue) => issue.number === number) ??
      null,
    issueText: (issue) => texts.read(issue.number),
    readsRunFiles: true,
    async checkRepository() {
      if (config.workflow.stateTracking !== "local") return;
      const cursor = await store.readCursor();
      if (
        cursor &&
        cursor.repository.toLowerCase() !==
          metadata.repository.name.toLowerCase()
      )
        throw Error("Local workflow data belongs to a different repository.");
    },
  };
}

function freeze(value: unknown): void {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
}
const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const clock: FeedClock = {
  now: () => Date.now(),
  every(ms, fn) {
    const timer = setInterval(fn, ms);
    timer.unref();
    return () => clearInterval(timer);
  },
  after(ms, fn) {
    const timer = setTimeout(fn, ms);
    timer.unref();
    return () => clearTimeout(timer);
  },
};

/**
 * Add the Web session to an issue detail. While a session is live, the
 * run-file copies of its span (console transcript, progress lines and the
 * "pending" notice) are hidden, so nothing appears twice. An ended session
 * hides nothing.
 */
export function withLiveSession(
  detail: IssueDetail,
  session: LiveSession | null,
): IssueDetail {
  if (!session) return { ...detail, session: null };
  // After the session ends, the run files are the record, as after a
  // terminal console run.
  if (session.state === "ended") return { ...detail, session };
  const since = Date.parse(session.startedAt);
  const thread = detail.thread.filter((entry) => {
    if (entry.id.endsWith(":interactive-pending")) return false;
    const duplicate =
      entry.id.includes(":console-planning.jsonl:") ||
      entry.id.includes(":history:");
    return !(duplicate && entry.at !== null && Date.parse(entry.at) >= since);
  });
  return { ...detail, thread, session };
}

export function createEligibleIssueResolver(input: {
  repoRoot: string;
  config: PatchmillConfig;
  metadata: BoardRepository;
  board: BoardState;
  warn: (message: string) => void;
}) {
  const { repoRoot, config, metadata, board, warn } = input;
  const runsRoot = resolve(repoRoot, config.paths.runsDir);
  const isOpen = (issue: Issue) =>
    issue.state === "open" &&
    Number.isSafeInteger(issue.number) &&
    issue.number > 0;
  const synthesize = (
    number: number,
    title: string | null | undefined,
    startedAt: string | null | undefined,
  ): Issue => ({
    number,
    title: title ?? `Issue #${number}`,
    body: "",
    labels: [],
    state: "closed",
    url: `${metadata.repository.url}/issues/${number}`,
    author: "",
    createdAt: startedAt ?? new Date(0).toISOString(),
    comments: [],
  });
  const isUnsuitable = async (issue: Issue): Promise<boolean> => {
    try {
      return (await board.roles(issue)).includes("unsuitable");
    } catch {
      warn(`Could not read workflow role for issue #${issue.number}.`);
      return false;
    }
  };
  async function reviewWaitIssue(number: number): Promise<Issue | null> {
    if (!board.readsRunFiles) return null;
    try {
      if (!(await probeIssueLock(join(runsRoot, `issue-${number}`, "lock"))))
        return null;
    } catch {
      return null;
    }
    const obs = await readIssueObservation({
      repoRoot,
      config,
      issue: number,
      warn,
    });
    if (!obs.live || !obs.waits.some((w) => w.kind === "review")) return null;
    const candidate = synthesize(number, obs.title, obs.startedAt);
    return (await isUnsuitable(candidate)) ? null : candidate;
  }
  async function retainedIssue(number: number): Promise<Issue | null> {
    if (!board.readsRunFiles) return null;
    const obs = await readIssueObservation({
      repoRoot,
      config,
      issue: number,
      warn,
    });
    if (!obs.live && !(obs.records?.length ?? 0)) return null;
    const candidate = synthesize(number, obs.title, obs.startedAt);
    return (await isUnsuitable(candidate)) ? null : candidate;
  }
  async function listEligible(
    hostIssues: readonly Issue[],
  ): Promise<readonly Issue[]> {
    const unique = new Map<number, Issue>();
    for (const issue of hostIssues) {
      if (isOpen(issue)) unique.set(issue.number, issue);
    }
    if (board.readsRunFiles) {
      let entries: import("node:fs").Dirent[] = [];
      try {
        entries = await fs.readdir(runsRoot, { withFileTypes: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const match = /^issue-([1-9]\d*)$/.exec(entry.name);
        if (!match) continue;
        const number = Number(match[1]);
        if (!Number.isSafeInteger(number) || unique.has(number)) continue;
        const extra = await reviewWaitIssue(number);
        if (extra) unique.set(number, extra);
      }
    }
    return [...unique.values()].sort((a, b) => a.number - b.number);
  }
  async function resolveOne(
    hostIssues: readonly Issue[],
    number: number,
    options?: { retained?: boolean; hasLiveSession?: boolean },
  ): Promise<Issue | null> {
    const open = hostIssues.find((i) => i.number === number && isOpen(i));
    if (open) return open;
    const review = await reviewWaitIssue(number);
    if (review) return review;
    if (options?.retained) {
      const retained = await retainedIssue(number);
      if (retained) return retained;
      if (options.hasLiveSession) {
        const candidate = synthesize(number, null, null);
        return (await isUnsuitable(candidate)) ? null : candidate;
      }
    }
    return null;
  }
  async function readEligibleIssues(): Promise<
    readonly { readonly number: number; readonly title: string | null }[]
  > {
    await board.checkRepository();
    const host = await board.read();
    const all = await listEligible(host.issues);
    const result: { readonly number: number; readonly title: string | null }[] =
      [];
    for (const issue of all) {
      if (await isUnsuitable(issue)) continue;
      result.push({ number: issue.number, title: issue.title || null });
    }
    return result;
  }
  return { listEligible, resolveOne, isUnsuitable, readEligibleIssues };
}

export function createFileRunDataSource(input: {
  repoRoot: string;
  config: PatchmillConfig;
  host: Pick<Host, "listOpenIssues" | "listOpenPullRequests" | "viewIssue">;
  metadata: BoardRepository;
  runner: CommandRunner;
  now: () => Date;
  warn: (message: string) => void;
  clock?: FeedClock;
  epoch?: () => string;
  sessions?: Pick<SessionHub, "current" | "subscribe">;
  /** Board state; without it, the host board cache and run files. */
  board?: BoardState;
}): RunDataSource {
  const { config, metadata, warn, sessions } = input;
  const live = (number: number) => sessions?.current(number) ?? null;
  const board = input.board ?? createFileBoardState(input);
  const cache = { read: () => board.read() };
  const checkRepository = () => board.checkRepository();
  const pending = new Map<number | null, Promise<RunDataSnapshot>>();
  const repository = {
    ...input,
    baseBranch: metadata.baseBranch,
    repositoryUrl: metadata.pushRepository.url,
    provider: config.host.provider,
  };
  function documents() {
    return createDocumentLinkReader(repository);
  }
  // Blob IDs never change, so parsed documents outlive a snapshot.
  const contentCache = createDocumentCache();
  function issueDocuments() {
    return createIssueDocumentReader({ ...repository, cache: contentCache });
  }
  /** Roles, run and branches of an issue the page shows, or null. */
  async function observeIssue(issue: Issue, pulls: readonly PullRequest[]) {
    let roles: readonly WorkflowStatus[] = [];
    try {
      roles = await board.roles(issue);
    } catch {
      warn(`Could not read workflow role for issue #${issue.number}.`);
    }
    if (roles.includes("unsuitable")) return null;
    const run = board.readsRunFiles
      ? await readIssueObservation({ ...input, issue: issue.number })
      : emptyObservation();
    const associated = associatePullRequests({
      issue: issue.number,
      candidates: pulls,
      observed: run.pullRequest,
      historical: run.historicalPullRequests ?? [],
      pushRepository: metadata.pushRepository.slug,
      baseBranch: metadata.baseBranch,
    });
    const branches = [
      ...(run.branch ? [run.branch] : []),
      ...associated.branches,
    ];
    return { roles, run, associated, branches };
  }
  async function projectIssue(
    issue: Issue,
    pulls: readonly PullRequest[],
    links: ReturnType<typeof documents>,
    withDetail: boolean,
  ) {
    const observed = await observeIssue(issue, pulls);
    if (!observed) return null;
    const { roles, run, associated, branches } = observed;
    let documentLinks: readonly DocumentLink[] = [];
    try {
      documentLinks = await links(issue.number, branches);
    } catch {
      warn(`Could not read document links for issue #${issue.number}.`);
    }
    const summary = projectBoardIssue({
      issue,
      roles,
      run,
      pullRequests: associated.pullRequests,
      documentLinks,
    });
    if (!summary) return null;
    if (!withDetail) return { summary, detail: null };
    let artifacts: readonly Artifact[] = [];
    try {
      artifacts = (await issueDocuments()(issue.number, branches)).artifacts;
    } catch {
      warn(`Could not read documents for issue #${issue.number}.`);
    }
    return {
      summary,
      detail: await readIssueDetail({
        ...input,
        issue,
        summary,
        observation: run,
        artifacts,
        readsRunFiles: board.readsRunFiles,
      }),
    };
  }
  const resolver = createEligibleIssueResolver({
    repoRoot: input.repoRoot,
    config,
    metadata,
    board,
    warn,
  });
  async function snapshot(selection?: {
    issue: number;
  }): Promise<RunDataSnapshot> {
    await checkRepository();
    const host = await cache.read(),
      links = documents();
    const issues: IssueSummary[] = [],
      details: Record<string, IssueDetail> = {};
    const eligibleIssues = await resolver.listEligible(host.issues);
    for (const issue of eligibleIssues) {
      const projected = await projectIssue(
        issue,
        host.pullRequests,
        links,
        selection?.issue === issue.number,
      );
      if (projected) {
        issues.push(projected.summary);
        if (projected.detail)
          details[String(issue.number)] = withLiveSession(
            projected.detail,
            live(issue.number),
          );
      }
    }
    const repository = { ...metadata.repository };
    const boardRevision = hash({ repository, issues });
    const result: RunDataSnapshot = {
      repository,
      source: "live",
      revision: selection ? hash({ boardRevision, details }) : boardRevision,
      syncedAt: host.syncedAt,
      sessions: !!sessions,
      issues,
      details,
    };
    freeze(result);
    return result;
  }
  const feed = createIssueFeed({
    clock: input.clock ?? clock,
    epoch: input.epoch ?? (() => randomBytes(4).toString("hex")),
    warn,
    ...(sessions ? { sessions } : {}),
    fingerprint: async (issue) =>
      (await board.fingerprint(issue)) +
      "\n" +
      (await issueRefsFingerprint({
        ...input,
        issue,
        baseBranch: metadata.baseBranch,
      })),
    async project(number, options) {
      await checkRepository();
      const host = await cache.read();
      const issue = await resolver.resolveOne(host.issues, number, {
        ...(options?.retained ? { retained: true } : {}),
        ...(live(number) ? { hasLiveSession: true } : {}),
      });
      if (!issue) return null;
      const projected = await projectIssue(
        issue,
        host.pullRequests,
        documents(),
        true,
      );
      if (!projected?.detail) return null;
      // After the last await: the feed folds later session changes itself.
      const detail = withLiveSession(projected.detail, live(number));
      const response = {
        schemaVersion: 1 as const,
        repository: { ...metadata.repository },
        source: "live" as const,
        revision: hash(projected.detail),
        syncedAt: host.syncedAt,
        sessions: !!sessions,
        issue: detail,
      };
      freeze(response);
      return response;
    },
  });
  return {
    snapshot(selection) {
      const key = selection?.issue ?? null;
      let work = pending.get(key);
      if (!work) {
        work = snapshot(selection).finally(() => {
          pending.delete(key);
        });
        pending.set(key, work);
      }
      return work;
    },
    subscribe: feed.subscribe,
    async issueText(number) {
      await checkRepository();
      const listed = await board.issue(number);
      // Also an issue that closed while a reader had its page open.
      const issue = await resolver.resolveOne(listed ? [listed] : [], number, {
        retained: true,
        ...(live(number) ? { hasLiveSession: true } : {}),
      });
      if (!issue || (await resolver.isUnsuitable(issue))) return null;
      const text = await board.issueText(issue);
      return text && issueTextResponse(text, config.host.provider);
    },
    async documentFile(number, id) {
      await checkRepository();
      const host = await cache.read();
      const issue = await resolver.resolveOne(host.issues, number);
      const observed = issue && (await observeIssue(issue, host.pullRequests));
      if (!observed) return null;
      try {
        return await (
          await issueDocuments()(number, observed.branches)
        ).file(id);
      } catch {
        warn(`Could not read documents for issue #${number}.`);
        return null;
      }
    },
  };
}
