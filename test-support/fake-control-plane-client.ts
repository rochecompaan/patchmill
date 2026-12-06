import {
  ControlPlaneError,
  type ControlPlaneClient,
} from "../src/control-plane/client.ts";
import type {
  IssueRecord,
  StatusWriteRequest,
  StoredStatusChange,
} from "../src/control-plane/protocol.ts";

export function record(
  number: number,
  overrides: Partial<IssueRecord> = {},
): IssueRecord {
  return {
    number,
    title: `Issue ${number}`,
    body: "",
    labels: [],
    state: "open",
    url: `https://github.com/o/r/issues/${number}`,
    author: "alice",
    createdAt: "2026-12-01T00:00:00Z",
    comments: [],
    status: "untriaged",
    revision: "0",
    questionUrls: [],
    ...overrides,
  };
}

export type Write = {
  n: number;
  write: Omit<StatusWriteRequest, "repository">;
};

/** An in-memory control plane with revision checks and write IDs. */
export class FakeClient implements ControlPlaneClient {
  readonly url = "http://fake";
  issuesById = new Map<number, IssueRecord>();
  history = new Map<number, StoredStatusChange[]>();
  writes: Write[] = [];
  calls: string[] = [];
  next = 1;
  /** Errors thrown by the next calls, in order, before the call runs. */
  failures: ControlPlaneError[] = [];
  /** Errors thrown by setStatus after it has committed. */
  lostResponses = 0;
  signals: (AbortSignal | undefined)[] = [];

  constructor(issues: IssueRecord[]) {
    for (const issue of issues) this.issuesById.set(issue.number, issue);
  }

  private enter(name: string, options?: { signal?: AbortSignal }) {
    this.calls.push(name);
    this.signals.push(options?.signal);
    const failure = this.failures.shift();
    if (failure) throw failure;
  }

  private get(n: number): IssueRecord {
    const issue = this.issuesById.get(n);
    if (!issue) throw new ControlPlaneError("not-found", "Unknown issue.");
    return structuredClone(issue);
  }

  async health() {}
  async issues(
    _filter?: { state: "open" | "all" },
    options?: { signal?: AbortSignal },
  ) {
    this.enter("issues", options);
    return {
      issues: [...this.issuesById.values()]
        .filter((i) => i.state === "open")
        .map((i) => structuredClone(i)),
      syncedAt: null,
    };
  }
  async issue(n: number, options?: { signal?: AbortSignal }) {
    this.enter(`issue:${n}`, options);
    return this.get(n);
  }
  async syncIssue(n: number, options?: { signal?: AbortSignal }) {
    this.enter(`sync:${n}`, options);
    return this.get(n);
  }
  async statusHistory(n: number, options?: { signal?: AbortSignal }) {
    this.enter(`history:${n}`, options);
    return this.history.get(n) ?? [];
  }
  async setStatus(
    n: number,
    write: Omit<StatusWriteRequest, "repository">,
    options?: { signal?: AbortSignal },
  ) {
    this.enter(`setStatus:${n}`, options);
    this.writes.push({ n, write: structuredClone(write) });
    const issue = this.get(n);
    const changes = this.history.get(n) ?? [];
    const latest = changes.at(-1);
    if (latest && latest.writeId === write.writeId)
      return { revision: latest.revision };
    if (issue.revision !== write.ifRevision)
      throw new ControlPlaneError(
        "conflict",
        "Control plane: changed",
        "revision-conflict",
      );
    const revision = String(this.next++);
    changes.push({
      at: "2026-12-04T10:00:00.000Z",
      ...write.change,
      revision,
      writeId: write.writeId,
    });
    this.history.set(n, changes);
    this.issuesById.set(n, {
      ...issue,
      status: write.change.status,
      statusSince: "2026-12-04T10:00:00.000Z",
      revision,
      questionUrls: [
        ...issue.questionUrls,
        ...(write.change.questionUrl ? [write.change.questionUrl] : []),
      ],
    });
    if (this.lostResponses > 0) {
      this.lostResponses--;
      throw new ControlPlaneError("transport", "lost response");
    }
    return { revision };
  }
  async takeTriageLock(): Promise<never> {
    throw new Error("FakeClient has no triage lock");
  }
  async renewTriageLock(): Promise<never> {
    throw new Error("FakeClient has no triage lock");
  }
  async releaseTriageLock(): Promise<never> {
    throw new Error("FakeClient has no triage lock");
  }
  async forceReleaseTriageLock(): Promise<never> {
    throw new Error("FakeClient has no triage lock");
  }
}
