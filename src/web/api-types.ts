import type { RunWait, RunWaitKind } from "../kernel/run-snapshot.ts";
export type { RunWait, RunWaitKind };

export type ColumnId =
  | "triage"
  | "ready"
  | "planning"
  | "review"
  | "implementing"
  | "code"
  | "blocked";

export type IssueStatus =
  | "none"
  | "working"
  | "waiting"
  | "idle"
  | "paused"
  | "blocked"
  | "done";

export type PhaseId =
  | "brainstorm"
  | "spec"
  | "spec-review"
  | "plan"
  | "plan-review"
  | "implement"
  | "code-review";

export interface Repository {
  readonly name: string;
  readonly url: string;
}

export interface Label {
  readonly name: string;
  /** The host colour as `#rrggbb`, or null when the host gives none. */
  readonly color: string | null;
}

export interface PullRequest {
  readonly number: number;
  readonly label: string;
  readonly url: string;
  readonly state: "open" | "merged" | "closed";
  readonly kind: "spec" | "plan" | "implementation";
}

export interface ArtifactLink {
  readonly id: string;
  readonly kind:
    | "design"
    | "spec"
    | "plan"
    | "mockup"
    | "diagram"
    | "explainer"
    | "shots";
  readonly title: string;
}

export interface DocumentLink {
  readonly kind: "spec" | "plan";
  readonly url: string;
}

export interface IssueSummary {
  readonly live: boolean;
  readonly documentLinks: readonly DocumentLink[];
  /** Null when the host did not report it. */
  readonly commentCount: number | null;
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly labels: readonly Label[];
  readonly column: ColumnId;
  readonly status: IssueStatus;
  readonly terminal: boolean;
  readonly phase: PhaseId | null;
  readonly step: string | null;
  readonly elapsedSeconds: number | null;
  readonly blockedReason: string | null;
  readonly waitingReason: string | null;
  readonly waits: readonly RunWait[];
  readonly pullRequests: readonly PullRequest[];
  readonly artifacts: readonly ArtifactLink[];
}

export interface BoardResponse {
  readonly schemaVersion: 1;
  readonly repository: Repository;
  readonly source: "sample" | "live";
  readonly revision: string;
  readonly syncedAt: string | null;
  readonly issues: readonly IssueSummary[];
}

export interface BoardQueue {
  /** Why the order is what it is, or null when the hook made it. */
  readonly note: string | null;
  /** The hook still runs. Ask again soon. */
  readonly pending: boolean;
  /** The issue that starts next, or null when none can or nobody knows. */
  readonly next: number | null;
  readonly started: readonly QueueLine[];
  readonly sections: readonly QueueSection[];
}

export interface QueueLine {
  readonly issue: number;
  /** Null for an issue that cannot start. */
  readonly place: number | null;
  /** The reason for the place, or null. */
  readonly reason: string | null;
  /** What the issue waits for, or null. A started issue can have it too. */
  readonly waitsFor: string | null;
}

export interface QueueSection {
  /** Stable and unique, also when a group shows twice. */
  readonly id: string;
  readonly name: string;
  readonly ready: readonly QueueLine[];
  readonly waiting: readonly QueueLine[];
  /** Null when the name is not the title of an open milestone. */
  readonly progress: {
    /** Null when the host does not report it. */
    readonly closed: number | null;
    readonly started: number;
    readonly ready: number;
    readonly waiting: number;
  } | null;
}

/** The board and its queue, so that both always belong together. */
export type QueueResponse = BoardResponse & { readonly queue: BoardQueue };

export interface IssueResponse {
  readonly schemaVersion: 1;
  readonly repository: Repository;
  readonly source: "sample" | "live";
  readonly revision: string;
  readonly syncedAt: string | null;
  /** The server has a Session hub. `--sample` is view only. */
  readonly sessions: boolean;
  readonly issue: IssueDetail;
}

export interface IssueDetail {
  readonly run: {
    readonly startedAt: string;
    readonly activeSince: string | null;
    readonly finishedAt: string | null;
    readonly outcome:
      | "completed"
      | "stopped"
      | "paused"
      | "incomplete"
      | "active";
    /** Recorded reason of a stopped or incomplete run, else null. */
    readonly reason: string | null;
  } | null;
  readonly summary: IssueSummary;
  readonly participants: readonly string[];
  readonly thread: readonly ThreadEvent[];
  /** The issue's live or recently ended Web session. */
  readonly session: LiveSession | null;
  readonly artifacts: readonly Artifact[];
  readonly finalUsage: {
    readonly tokens: number | null;
    /** Null when a cost is unavailable or when all usage is unpriced. */
    readonly cost: {
      readonly amount: string;
      readonly currency: string;
      /** True when the amount leaves out Unpriced usage. */
      readonly partial: boolean;
    } | null;
    /** True when some usage is Unpriced and no cost is unavailable. */
    readonly unpriced: boolean;
  } | null;
}

export type Inline =
  | { readonly kind: "text" | "code"; readonly text: string }
  | { readonly kind: "strong" | "emphasis"; readonly text: string }
  | { readonly kind: "link"; readonly text: string; readonly href: string };

export type TextBlock =
  | {
      readonly kind: "paragraph" | "heading";
      readonly content: readonly Inline[];
    }
  | {
      readonly kind: "list";
      readonly ordered: boolean;
      readonly items: readonly (readonly Inline[])[];
    }
  | { readonly kind: "code"; readonly text: string; readonly lang?: string }
  | {
      readonly kind: "table";
      readonly headers: readonly string[];
      readonly rows: readonly (readonly string[])[];
    };

export type ThreadEvent = {
  readonly id: string;
  readonly at: string | null;
} & (
  | { readonly kind: "step"; readonly number: number; readonly label: string }
  | {
      readonly kind: "message";
      readonly author: string;
      readonly role: "agent" | "person";
      readonly blocks: readonly TextBlock[];
      readonly note: string | null;
    }
  | {
      readonly kind: "tool";
      readonly name: string;
      readonly arguments: Readonly<Record<string, unknown>>;
      readonly result: string | null;
      readonly state: "running" | "completed" | "stopped" | "failed";
    }
  | { readonly kind: "progress" | "earlier" | "prompt"; readonly text: string }
  | {
      readonly kind: "usage";
      readonly taskTokens: number;
      readonly totalTokens: number;
      readonly elapsedSeconds: number;
    }
  | {
      readonly kind: "divider";
      readonly tone: "advance" | "neutral" | "blocked";
      readonly text: string;
    }
  | { readonly kind: "error"; readonly title: string; readonly text: string }
  | {
      readonly kind: "artifact";
      readonly artifactId: string;
      readonly text: string;
    }
);

export type Artifact = ArtifactLink & {
  readonly path: string;
  readonly commit: string | null;
  readonly location: string;
  readonly draft: boolean;
  readonly sourceUrl: string | null;
} & (
    | {
        readonly kind: "spec" | "plan";
        readonly preview: {
          readonly kind: "document";
          readonly blocks: readonly TextBlock[];
        };
      }
    | {
        readonly kind: "design";
        /** The version that an approval question names. */
        readonly version: string;
        readonly preview: { readonly kind: "page"; readonly url: string };
      }
    | {
        readonly kind: "mockup" | "diagram" | "explainer";
        readonly preview: { readonly kind: "page"; readonly url: string };
      }
    | {
        readonly kind: "shots";
        readonly preview: {
          readonly kind: "gallery";
          readonly shots: readonly {
            readonly url: string;
            readonly path: string;
            readonly caption: string;
          }[];
        };
      }
  );

/** The description or one comment of an issue. */
export interface IssuePost {
  /** The host account name, or null when the account is gone. */
  readonly author: string | null;
  readonly at: string;
  readonly url: string | null;
  readonly blocks: readonly TextBlock[];
}

export interface IssueTextResponse {
  readonly schemaVersion: 1;
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly hostName: "GitHub" | "Forgejo";
  readonly description: IssuePost;
  /** Oldest first. */
  readonly comments: readonly IssuePost[];
  readonly readAt: string | null;
  /** The host could not be read; this is an earlier answer. */
  readonly stale: boolean;
}

export interface ApiError {
  readonly error: {
    readonly code:
      | "invalid_issue"
      | "not_found"
      | "internal_error"
      | "host_unavailable"
      | "invalid_request"
      | "invalid_author"
      | "unsupported_media_type"
      | "too_large"
      | "method_not_allowed"
      | import("./session/types.ts").HubErrorCode;
    readonly message: string;
  };
}

export type LiveSessionState =
  | "starting"
  | "idle"
  | "replying"
  | "question"
  | "pausing"
  | "ended";
export interface LiveQuestion {
  readonly id: string;
  readonly kind: "select" | "confirm";
  readonly title: string;
  readonly message: string | null;
  /** A confirm question offers "Yes" and "No". */
  readonly options: readonly string[];
}
export interface LiveSessionHeader {
  readonly id: string;
  readonly startedAt: string;
  readonly state: LiveSessionState;
  /** The last `setStatus("patchmill")` text. */
  readonly status: string | null;
  readonly question: LiveQuestion | null;
  readonly ended: {
    readonly reason: "finished" | "paused" | "crashed" | "refused";
    readonly message: string;
  } | null;
}
export interface LiveSession extends LiveSessionHeader {
  readonly entries: readonly ThreadEvent[];
}

/** Session data travels only in `session` updates and resets. */
export type IssueHeader = Omit<IssueDetail, "thread" | "session">;
export type IssueUpdate = { readonly id: string } & (
  | { readonly kind: "reset"; readonly issue: IssueResponse }
  | {
      readonly kind: "header";
      readonly header: IssueHeader;
      readonly syncedAt: string | null;
    }
  | {
      readonly kind: "thread";
      readonly after: string | null;
      readonly entries: readonly ThreadEvent[];
    }
  | { readonly kind: "unavailable" }
  | { readonly kind: "session"; readonly session: LiveSessionHeader | null }
  | {
      readonly kind: "session-entries";
      readonly entries: readonly ThreadEvent[];
    }
);

/** One person who has an issue page open. A name is a label. */
export type PresencePerson = {
  readonly name: string;
  readonly typing: boolean;
};
/** The full presence list. It has no ID and is never replayed. */
export type PresenceUpdate = {
  readonly kind: "presence";
  readonly people: readonly PresencePerson[];
};

export interface WaitingIssue {
  readonly issue: number;
  readonly title: string | null;
  readonly since: string;
  readonly wait: RunWait;
  readonly waits: readonly RunWait[];
}

export type BoardEvent =
  | { readonly kind: "waits"; readonly issues: readonly WaitingIssue[] }
  | {
      readonly kind: "notify";
      readonly issue: number;
      readonly title: string | null;
      readonly wait: RunWait;
    };
