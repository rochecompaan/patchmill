import { postQuestionThenRecord } from "./question.ts";
import { errorMessage } from "./errors.ts";
import type { LabelsConfig } from "../config/config.ts";
import type { Host, Issue } from "../host/types.ts";
import { WORKFLOW_STATUSES, type WorkflowStatus } from "./workflow-state.ts";
import { KERNEL_COMMENT, kernelComment } from "./comments.ts";
import { ensureLabels } from "./labels.ts";
import type {
  StatusUpdate,
  TrackedIssue,
  WorkflowState,
} from "./workflow-state.ts";

// Label conflict precedence deliberately differs from status display order.
const precedence: WorkflowStatus[] = [
  "inProgress",
  "ready",
  "done",
  "unsuitable",
  "needsInfo",
];

/** The status that counts when an issue has more than one. */
export function leadingStatus(
  statuses: readonly WorkflowStatus[],
): WorkflowStatus | "untriaged" {
  return precedence.find((status) => statuses.includes(status)) ?? "untriaged";
}

export class LabelWorkflowState implements WorkflowState {
  private labelsReady?: Promise<unknown>;
  private host: Host;
  private labels: LabelsConfig;

  constructor(host: Host, labels: LabelsConfig) {
    this.host = host;
    this.labels = labels;
  }

  async sync(): Promise<void> {}

  private tracked(issue: Issue): TrackedIssue {
    return {
      ...issue,
      status: leadingStatus(
        precedence.filter((status) =>
          issue.labels.includes(this.labels[status]),
        ),
      ),
      comments: issue.comments.map((comment) => ({
        ...comment,
        fromPatchmill: comment.body.startsWith(KERNEL_COMMENT),
      })),
    };
  }

  async openIssues(): Promise<TrackedIssue[]> {
    return (await this.host.listOpenIssues()).map((issue) =>
      this.tracked(issue),
    );
  }

  async issue(n: number): Promise<TrackedIssue> {
    return this.tracked(await this.host.viewIssue(n));
  }

  async setStatus(n: number, update: StatusUpdate): Promise<string[]> {
    await (this.labelsReady ??= ensureLabels(this.host, this.labels).catch(
      (error: unknown) => {
        delete this.labelsReady;
        throw error;
      },
    ));
    const label = this.labels[update.status];
    const comment = async () =>
      this.host.commentIssue(
        n,
        kernelComment({
          issue: n,
          label,
          summary: update.summary!,
          ...(update.cost !== undefined ? { cost: update.cost } : {}),
          ...(update.warnings ? { warnings: update.warnings } : {}),
        }),
      );
    await postQuestionThenRecord(
      update.question !== undefined && update.summary ? comment : undefined,
      async () => {
        await this.host.setLabels(
          n,
          [label],
          // Only status labels: the labels that a human sets stay on the issue.
          WORKFLOW_STATUSES.map((status) => this.labels[status]).filter(
            (other) => other !== label,
          ),
        );
      },
      { prefix: "Label update failed", noun: "comment" },
    );
    if (update.summary && update.question === undefined) {
      try {
        await comment();
      } catch (error) {
        return [`Comment failed: ${errorMessage(error)}`];
      }
    }
    return [];
  }
}
