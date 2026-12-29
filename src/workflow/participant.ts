type Visit = { runId: string; step: string; visit: number };

export type PromptVisit = Visit & {
  text: string;
  cwd: string;
  skill?: string;
  /** One folder for each visit. A resumed visit finds its session here. */
  sessionDir: string;
  /** Where `sendRequest` reaches this engine. */
  requestsDir: string;
  /** True after an accepted exit of this visit. */
  ended(): boolean;
};
/** `ended`: the step is over, or another request ended it. */
export type PromptEnd =
  | { kind: "ended" }
  /** The issue can show `reason`. Only the runner shows `output`. */
  | { kind: "failed"; reason: string; output?: string }
  | { kind: "left" }
  /** An old turn can still start, so no step may run now. */
  | { kind: "unsettled" };

export type AskVisit = Visit & {
  question: string;
  options: { exit: string; label: string }[];
  unattended?: string;
  /** Why the last chosen exit was refused. */
  refused?: string;
};
export type AskAnswer =
  | { kind: "chosen"; exit: string; by: "maintainer" | "unattended" }
  | { kind: "no-answer" }
  | { kind: "left" };

export type WaitVisit = Visit & { output: string };

/**
 * The people and agents that a run needs. Each signal aborts when the run
 * pauses, or when someone other than the step's agent ends or moves the step.
 * The engine starts the next step only after the call settles.
 */
export type Participant = {
  runPrompt(step: PromptVisit, signal: AbortSignal): Promise<PromptEnd>;
  ask(step: AskVisit, signal: AbortSignal): Promise<AskAnswer>;
  /** After a check that must run again: check now, or leave the run waiting. */
  checkAgain(step: WaitVisit, signal: AbortSignal): Promise<"check" | "leave">;
};
