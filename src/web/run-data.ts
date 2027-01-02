import type {
  Repository,
  IssueSummary,
  IssueDetail,
  IssueTextResponse,
  IssueUpdate,
  BoardQueue,
} from "./api-types.ts";
import type { IssueFile } from "./issue-documents.ts";

export interface RunDataSource {
  snapshot(selection?: { issue: number }): Promise<RunDataSnapshot>;
  /**
   * The board and its queue from one read. Absent when the server has no
   * queue. It can wait up to two seconds for the Selection hook.
   */
  queue?(): Promise<{ snapshot: RunDataSnapshot; queue: BoardQueue }>;
  /** Stops background work, such as a running Selection hook. */
  close?(): void;
  subscribe(
    selection: { issue: number; lastEventId: string | null },
    listener: (update: IssueUpdate) => void,
  ): () => void;
  /**
   * One HTML Issue document by the ID that the issue detail lists. Absent in
   * sample mode, where the file route answers 404.
   */
  documentFile?(issue: number, id: string): Promise<IssueFile | null>;
  /**
   * The description and comments, read when a person asks for them. Null when
   * the page does not show this issue. It rejects when the host fails.
   */
  issueText?(issue: number): Promise<IssueTextResponse | null>;
}

export interface RunDataSnapshot {
  readonly repository: Repository;
  readonly source: "sample" | "live";
  readonly revision: string;
  readonly syncedAt: string | null;
  /** The server has a Session hub. */
  readonly sessions: boolean;
  readonly issues: readonly IssueSummary[];
  readonly details: Readonly<Record<string, IssueDetail>>;
}
