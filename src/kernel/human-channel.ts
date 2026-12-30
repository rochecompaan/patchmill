import type { PhaseLaunch, PhaseRun } from "./launch.ts";
import type { WaitTracker } from "./run-snapshot.ts";

export type Wait =
  | { kind: "gate"; message: string }
  | { kind: "review"; message: string };
export type BlockAnswer = { kind: "guidance"; text: string } | { kind: "quit" };
export type HumanChannel = {
  /** Whether chat replies and dialogs require the terminal console. */
  readonly terminalOnly?: boolean;
  /** Attaches or clears the active RunSnapshot wait tracker during a run. */
  setWaitTracker?(tracker: WaitTracker | undefined): void;
  /** Runs planning in the Console session. Resolves with the confirmed
   * result, or `session.aborted` when the console quits. `feedback` holds the
   * reasons the previous submission failed verification. */
  runPlanning(launch: PhaseLaunch, feedback?: string): Promise<PhaseRun>;
  /** Runs implementation as a background worker. */
  runImplementation(launch: PhaseLaunch): Promise<PhaseRun>;
  /** Slice 2: continues the blocked worker with confirmed guidance. */
  resumeImplementation(
    launch: PhaseLaunch,
    guidance: string,
  ): Promise<PhaseRun>;
  awaitContinue(wait: Wait): Promise<"continue" | "quit">;
  /** Slice 2. */
  awaitGuidance(summary: string): Promise<BlockAnswer>;
  /** Asks whether a verified draft pull request goes to review. Any
   * missing answer, including a shutdown, is `"draft"`. */
  choosePullRequestReadiness(input: {
    issue: number;
    pullRequest: { number: number; url: string };
    draftFirst: boolean;
  }): Promise<"ready" | "draft">;
  /** Offers a choice during a Quota wait. The kernel aborts `signal` at the
   * end of the wait, and the answer is then "continue". A dismissed or missing
   * dialog does not end the wait. "quit" means that the console closes. */
  awaitQuotaReset(input: {
    until: Date;
    signal: AbortSignal;
  }): Promise<"continue" | "stop" | "quit">;
  /** A progress or stop line for the chat. */
  notify(text: string): void;
};
