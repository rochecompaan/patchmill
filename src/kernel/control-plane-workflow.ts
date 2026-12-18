import { randomUUID } from "node:crypto";
import {
  ControlPlaneError,
  type ControlPlaneClient,
  type RequestOptions,
} from "../control-plane/client.ts";
import type { IssueRecord } from "../control-plane/protocol.ts";
import type { Host } from "../host/types.ts";
import type { StatusChange } from "../state/store.ts";
import { postQuestionThenRecord } from "./question.ts";
import type {
  StatusUpdate,
  TrackedIssue,
  WorkflowState,
} from "./workflow-state.ts";

/**
 * What to do when the control plane cannot be reached or answers 503.
 * A Run attempt waits until it answers or the signal aborts; triage fails.
 */
export type OutagePolicy =
  | { kind: "fail"; signal?: AbortSignal }
  | {
      kind: "wait";
      signal: AbortSignal;
      sleep(ms: number, signal: AbortSignal): Promise<void>;
      random(): number;
    };

const MAX_DELAY_MS = 30_000;

function isOutage(error: unknown): boolean {
  return (
    error instanceof ControlPlaneError &&
    (error.kind === "transport" || error.kind === "unavailable")
  );
}

/**
 * The workflow state backend for control-plane mode. It reads and writes
 * status through the control plane and posts questions through the runner's
 * `Host`. It keeps nothing on disk.
 */
export class ControlPlaneWorkflowState implements WorkflowState {
  private readonly client: ControlPlaneClient;
  private readonly host: Pick<Host, "commentIssue">;
  private readonly outages: OutagePolicy;
  private readonly newWriteId: () => string;
  private readonly runner: string | undefined;
  private readonly onConflict: ((error: ControlPlaneError) => void) | undefined;
  /** The revision of each issue this instance read or wrote last. */
  private readonly revisions = new Map<number, string>();

  constructor(input: {
    client: ControlPlaneClient;
    host: Pick<Host, "commentIssue">;
    outages: OutagePolicy;
    newWriteId?: () => string;
    /** The runner name that each status write sends, in `patchmill run`. */
    runner?: string;
    /** Called with each conflict the control plane answers, before it is wrapped. */
    onConflict?: (error: ControlPlaneError) => void;
  }) {
    this.client = input.client;
    this.host = input.host;
    this.outages = input.outages;
    this.newWriteId = input.newWriteId ?? randomUUID;
    this.runner = input.runner;
    this.onConflict = input.onConflict;
  }

  async sync(issue?: number): Promise<void> {
    // The control plane polls on its own.
    if (issue === undefined) return;
    const record = await this.call((options) =>
      this.client.syncIssue(issue, options),
    );
    this.remember(record);
  }

  async openIssues(): Promise<TrackedIssue[]> {
    const { issues } = await this.call((options) =>
      this.client.issues({ state: "open" }, options),
    );
    return issues.map((record) => this.tracked(record));
  }

  async issue(n: number): Promise<TrackedIssue> {
    return this.tracked(
      await this.call((options) => this.client.issue(n, options)),
    );
  }

  async setStatus(n: number, update: StatusUpdate): Promise<string[]> {
    if (!this.revisions.has(n)) await this.issue(n);
    const writeId = this.newWriteId();
    await postQuestionThenRecord(
      update.question?.trim()
        ? () => this.host.commentIssue(n, update.question!)
        : undefined,
      async (questionUrl) => {
        const change: Omit<StatusChange, "at"> = {
          status: update.status,
          ...(update.runId !== undefined ? { runId: update.runId } : {}),
          ...(update.summary !== undefined ? { summary: update.summary } : {}),
          ...(update.cost !== undefined ? { cost: update.cost } : {}),
          ...(update.warnings !== undefined
            ? { warnings: update.warnings }
            : {}),
          ...(questionUrl !== undefined ? { questionUrl } : {}),
        };
        const ifRevision = this.revisions.get(n)!;
        try {
          // Only the status write is retried, never the question post.
          const { revision } = await this.call((options) =>
            this.client.setStatus(
              n,
              {
                ifRevision,
                writeId,
                ...(this.runner !== undefined ? { runner: this.runner } : {}),
                change,
              },
              options,
            ),
          );
          this.revisions.set(n, revision);
        } catch (error) {
          if (error instanceof ControlPlaneError && error.kind === "conflict")
            throw new Error(`issue #${n} changed since Patchmill read it.`, {
              cause: error,
            });
          throw error;
        }
      },
      { prefix: "Status update failed", noun: "question" },
    );
    return [];
  }

  private remember(record: IssueRecord): void {
    this.revisions.set(record.number, record.revision);
  }

  private tracked(record: IssueRecord): TrackedIssue {
    this.remember(record);
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { revision, questionUrls, ...issue } = record;
    const urls = new Set(questionUrls);
    return {
      ...issue,
      comments: issue.comments.map((comment) => ({
        ...comment,
        fromPatchmill: comment.url !== undefined && urls.has(comment.url),
      })),
    };
  }

  /** Runs one client call under the outage policy and reports conflicts. */
  private async call<T>(
    fn: (options: RequestOptions) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.attempt(fn);
    } catch (error) {
      if (error instanceof ControlPlaneError && error.kind === "conflict")
        this.onConflict?.(error);
      throw error;
    }
  }

  private async attempt<T>(
    fn: (options: RequestOptions) => Promise<T>,
  ): Promise<T> {
    const policy = this.outages;
    if (policy.kind === "fail")
      return fn(policy.signal ? { signal: policy.signal } : {});
    for (let attempt = 1; ; attempt++) {
      if (policy.signal.aborted) throw policy.signal.reason;
      try {
        return await fn({ signal: policy.signal });
      } catch (error) {
        if (policy.signal.aborted) throw policy.signal.reason;
        if (!isOutage(error)) throw error;
      }
      const delay =
        Math.min(MAX_DELAY_MS, 1_000 * 2 ** (attempt - 1)) *
        (0.5 + policy.random() / 2);
      await policy.sleep(delay, policy.signal);
    }
  }
}
