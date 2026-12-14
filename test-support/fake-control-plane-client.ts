import {
  ControlPlaneError,
  type ControlPlaneClient,
} from "../src/control-plane/client.ts";
import type {
  Assignment,
  AssignmentMode,
  AssignmentRow,
  IssueRecord,
  NextAssignmentResponse,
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
  /** Every assignment in any state, by ID. */
  assignmentsById = new Map<string, Assignment>();
  /** Hand-backs in order: abandonments with a runner. */
  handedBack: { id: string; runner: string; reason: string }[] = [];
  maxAssignmentsPerRunner = 3;
  private nextAssignmentId = 1;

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
    if (write.runner !== undefined) {
      const holder = this.activeOf(n)?.runner;
      if (holder !== write.runner)
        throw new ControlPlaneError(
          "conflict",
          "Control plane: not the owner",
          "ownership-conflict",
        );
    }
    if (issue.revision !== write.ifRevision)
      throw new ControlPlaneError(
        "conflict",
        "Control plane: changed",
        "revision-conflict",
      );
    const revision = this.record(n, write);
    if (this.lostResponses > 0) {
      this.lostResponses--;
      throw new ControlPlaneError("transport", "lost response");
    }
    return { revision };
  }
  /** Appends a status change without checks; returns the revision. */
  record(
    n: number,
    write: Omit<StatusWriteRequest, "repository" | "ifRevision">,
  ): string {
    const issue = this.get(n);
    const changes = this.history.get(n) ?? [];
    const revision = String(this.next++);
    changes.push({
      at: "2026-12-04T10:00:00.000Z",
      ...write.change,
      revision,
      writeId: write.writeId,
      ...(write.runner !== undefined ? { runner: write.runner } : {}),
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
    return revision;
  }

  /** Adds an active assignment directly, as an earlier selection would. */
  assign(
    issue: number,
    runner: string,
    overrides: Partial<Assignment> = {},
  ): Assignment {
    const id = `00000000-0000-4000-8000-${String(this.nextAssignmentId++).padStart(12, "0")}`;
    const assignment: Assignment = {
      id,
      issue,
      runner,
      state: "active",
      mode: "unattended",
      paused: false,
      createdAt: `2026-12-04T10:00:${String(this.nextAssignmentId).padStart(2, "0")}.000Z`,
      updatedAt: "2026-12-04T10:00:00.000Z",
      ...overrides,
    };
    this.assignmentsById.set(id, assignment);
    return structuredClone(assignment);
  }

  private activeOf(n: number): Assignment | undefined {
    return [...this.assignmentsById.values()].find(
      (a) => a.issue === n && a.state === "active",
    );
  }

  private owned(id: string): Assignment {
    const found = this.assignmentsById.get(id);
    if (!found)
      throw new ControlPlaneError(
        "not-found",
        "Unknown assignment.",
        "not-found",
      );
    return found;
  }

  async nextAssignment(
    input: { runner: string; mode: AssignmentMode },
    options?: { signal?: AbortSignal },
  ): Promise<NextAssignmentResponse> {
    this.enter("nextAssignment", options);
    const active = [...this.assignmentsById.values()].filter(
      (a) => a.runner === input.runner && a.state === "active",
    );
    if (active.length >= this.maxAssignmentsPerRunner)
      return { result: "at-capacity" };
    const taken = new Set(
      [...this.assignmentsById.values()]
        .filter((a) => a.state !== "abandoned")
        .map((a) => a.issue),
    );
    const candidate = [...this.issuesById.values()]
      .filter(
        (i) =>
          i.state === "open" && i.status === "ready" && !taken.has(i.number),
      )
      .sort(
        (a, b) => a.createdAt.localeCompare(b.createdAt) || a.number - b.number,
      )[0];
    if (!candidate) return { result: "none" };
    const assignment = this.assign(candidate.number, input.runner, {
      mode: input.mode,
    });
    this.record(candidate.number, {
      writeId: `assign:${assignment.id}`,
      runner: input.runner,
      change: { status: "inProgress" },
    });
    return {
      result: "assigned",
      assignment,
      issue: this.get(candidate.number),
    };
  }

  async assignments(
    filter: { runner?: string },
    options?: { signal?: AbortSignal },
  ): Promise<AssignmentRow[]> {
    this.enter("assignments", options);
    return [...this.assignmentsById.values()]
      .filter(
        (a) =>
          a.state === "active" &&
          (filter.runner === undefined || a.runner === filter.runner),
      )
      .sort(
        (a, b) =>
          a.runner.localeCompare(b.runner) ||
          a.createdAt.localeCompare(b.createdAt),
      )
      .map((a) => {
        const issue = this.issuesById.get(a.issue);
        return {
          ...structuredClone(a),
          title: issue?.title ?? "",
          status: issue?.status ?? "untriaged",
          issueState: issue?.state ?? "open",
        };
      });
  }

  async completeAssignment(
    id: string,
    input: { runner: string },
    options?: { signal?: AbortSignal },
  ): Promise<Assignment> {
    this.enter(`completeAssignment:${id}`, options);
    const found = this.owned(id);
    if (found.runner !== input.runner)
      throw new ControlPlaneError(
        "conflict",
        "Control plane: owner",
        "ownership-conflict",
      );
    if (found.state === "abandoned")
      throw new ControlPlaneError(
        "conflict",
        "Control plane: state",
        "lifecycle-conflict",
      );
    found.state = "completed";
    found.completedAt = "2026-12-04T10:00:00.000Z";
    return structuredClone(found);
  }

  async abandonAssignment(
    id: string,
    input: { requester: string; reason: string; runner?: string },
    options?: { signal?: AbortSignal },
  ): Promise<Assignment> {
    this.enter(`abandonAssignment:${id}`, options);
    const found = this.owned(id);
    if (found.state === "abandoned") return structuredClone(found);
    if (input.runner !== undefined && found.runner !== input.runner)
      throw new ControlPlaneError(
        "conflict",
        "Control plane: owner",
        "ownership-conflict",
      );
    if (found.state === "completed")
      throw new ControlPlaneError(
        "conflict",
        "Control plane: state",
        "lifecycle-conflict",
      );
    found.state = "abandoned";
    found.abandonedBy = input.requester;
    found.abandonReason = input.reason;
    if (input.runner !== undefined)
      this.handedBack.push({ id, runner: input.runner, reason: input.reason });
    this.record(found.issue, {
      writeId: `abandon:${id}`,
      ...(input.runner !== undefined ? { runner: input.runner } : {}),
      change: { status: "ready", summary: input.reason },
    });
    return structuredClone(found);
  }

  async pauseAssignment(
    id: string,
    _input: { requester: string },
    options?: { signal?: AbortSignal },
  ): Promise<Assignment> {
    this.enter(`pauseAssignment:${id}`, options);
    return this.setPaused(id, true);
  }

  async resumeAssignment(
    id: string,
    _input: { requester: string },
    options?: { signal?: AbortSignal },
  ): Promise<Assignment> {
    this.enter(`resumeAssignment:${id}`, options);
    return this.setPaused(id, false);
  }

  private setPaused(id: string, paused: boolean): Assignment {
    const found = this.owned(id);
    if (found.state !== "active")
      throw new ControlPlaneError(
        "conflict",
        "Control plane: state",
        "lifecycle-conflict",
      );
    found.paused = paused;
    return structuredClone(found);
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
