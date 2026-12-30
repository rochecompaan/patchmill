import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { QUESTION_CLOSED_STATUS } from "../kernel/pi-rpc-protocol.ts";
import type {
  Advance,
  StepAnswer,
  WorkflowEngine,
} from "../workflow/engine.ts";
import { shown } from "../workflow/engine-text.ts";
import type {
  AskAnswer,
  AskVisit,
  Participant,
  PromptEnd,
  PromptVisit,
  WaitVisit,
} from "../workflow/participant.ts";
import { STEP_DONE_TOOL } from "../workflow/prompt-text.ts";

/** The turns of the parent session. */
export type ParentTurn = {
  /** Call it right before a prompt goes to an idle session. */
  sending(): void;
  /** Stops the turn that runs, or that the last sent prompt starts. */
  abort(): void;
  /**
   * True when no turn runs and no sent prompt is about to start one. False when
   * Pi did not start a sent prompt in time: its turn can still come.
   */
  settled(): Promise<boolean>;
  /** Resolves when no turn runs and no late turn can still come. */
  idle(): Promise<void>;
};
export type ConsoleWorkflow = ReturnType<typeof consoleWorkflow>;

/** Pi gives no event for a prompt that it refuses, for example without a login. */
const START_MS = 10_000;

/** Follows the turns by Pi's events. `stop` is the abort of Pi's context. */
export function followParentTurn(stop: () => void, startMs = START_MS) {
  let state: "idle" | "starting" | "unknown" | "running" = "idle";
  let stopAtStart = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let waiting: ((settled: boolean) => void)[] = [];
  let untilIdle: (() => void)[] = [];
  const answer = (settled: boolean) => {
    const done = waiting;
    waiting = [];
    for (const resolve of done) resolve(settled);
  };
  const tooLate = () => {
    state = "unknown";
    answer(false);
  };
  return {
    sending() {
      if (state === "running") return;
      clearTimeout(timer);
      state = "starting";
      timer = setTimeout(tooLate, startMs);
      timer.unref?.();
    },
    abort() {
      if (state === "starting" || state === "unknown") stopAtStart = true;
      else if (state === "running") stop();
    },
    settled: () =>
      state === "idle" || state === "unknown"
        ? Promise.resolve(state === "idle")
        : new Promise<boolean>((resolve) => waiting.push(resolve)),
    idle: () =>
      state === "idle"
        ? Promise.resolve()
        : new Promise<void>((resolve) => untilIdle.push(resolve)),
    /** For `agent_start`. */
    started() {
      clearTimeout(timer);
      state = "running";
      if (stopAtStart) stop();
      stopAtStart = false;
    },
    /** For `agent_settled`. */
    ended() {
      clearTimeout(timer);
      state = "idle";
      stopAtStart = false;
      answer(true);
      const idle = untilIdle;
      untilIdle = [];
      for (const resolve of idle) resolve();
    },
  };
}

/** Resolves when `signal` is aborted. */
export const aborted = (signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });

const TURN_PENDING =
  "The run paused: Pi has not started the last prompt, and could still do so. Restart the console, and then start the run again.";

const refuse = (reason: string): StepAnswer => ({ ok: false, reason });

/** Runs prompt and ask steps in the parent session, with the maintainer. */
export function consoleWorkflow(input: {
  pi: Pick<
    ExtensionAPI,
    "sendUserMessage" | "getActiveTools" | "setActiveTools"
  >;
  turn: ParentTurn;
  /** Resolves with nothing when the maintainer closes the dialog. */
  select: (
    title: string,
    options: string[],
    opts?: { signal?: AbortSignal },
  ) => Promise<string | undefined>;
  awaitContinue(
    message: string,
    signal: AbortSignal,
  ): Promise<"continue" | "quit">;
  setStatus(key: string, text: string | undefined): void;
  notify(line: string): void;
  /** Aborts when the console shuts down. Every open step is then left. */
  closing: AbortSignal;
}) {
  const { pi, turn, closing } = input;
  let engine: Pick<WorkflowEngine, "current" | "endStep"> | undefined;
  /** `advance` waits for these, so that none changes the run after it. */
  const ending = new Set<Promise<StepAnswer>>();
  const admit = (answer: Promise<StepAnswer>) => {
    ending.add(answer);
    return answer.finally(() => ending.delete(answer));
  };
  /** True while the turn of a prompt that Pi did not start in time can come. */
  let late = false;
  /** The visit that the tool can end. */
  let running: { visit: number; finish: () => void } | undefined;

  function setTool(active: boolean): void {
    const others = pi
      .getActiveTools()
      .filter((name) => name !== STEP_DONE_TOOL);
    pi.setActiveTools(active ? [...others, STEP_DONE_TOOL] : others);
  }

  async function runPrompt(
    { visit, text }: PromptVisit,
    signal: AbortSignal,
  ): Promise<PromptEnd> {
    const stopped = aborted(AbortSignal.any([signal, closing]));
    // An older turn must be over, so that it cannot end this step.
    await Promise.race([turn.settled(), stopped]);
    if (signal.aborted || closing.aborted) return { kind: "left" };
    const finished = Promise.withResolvers<"agent">();
    const mine = { visit, finish: () => finished.resolve("agent") };
    running = mine;
    setTool(true);
    turn.sending();
    pi.sendUserMessage(text, { deliverAs: "followUp" });
    const by = await Promise.race([finished.promise, stopped]);
    if (running === mine) running = undefined;
    // Pi ends every turn of a session that shuts down.
    if (closing.aborted) return { kind: "left" };
    setTool(false);
    if (by !== "agent") turn.abort();
    const settled = await Promise.race([turn.settled(), aborted(closing)]);
    if (settled === false) {
      late = true;
      input.notify(TURN_PENDING);
      return { kind: "unsettled" };
    }
    return { kind: by === "agent" ? "ended" : "left" };
  }

  async function ask(step: AskVisit, signal: AbortSignal): Promise<AskAnswer> {
    const open = AbortSignal.any([signal, closing]);
    const title = step.refused
      ? `${step.refused}\n\n${step.question}`
      : step.question;
    for (;;) {
      if (open.aborted) return { kind: "left" };
      const choice = await input.select(
        title,
        step.options.map((option) => option.label),
        { signal: open },
      );
      if (closing.aborted) return { kind: "left" };
      if (signal.aborted) {
        input.setStatus(QUESTION_CLOSED_STATUS, title);
        input.setStatus(QUESTION_CLOSED_STATUS, undefined);
        await reportMove(step);
        return { kind: "left" };
      }
      const chosen = step.options.find((option) => option.label === choice);
      if (chosen)
        return { kind: "chosen", exit: chosen.exit, by: "maintainer" };
      const next = await input.awaitContinue(
        `The question of workflow step "${step.step}" is still open: ${step.question}\n\nNext: when the maintainer wants to answer, call \`patchmill_continue_issue_run\`. Patchmill then asks again. Do not answer for the maintainer.`,
        open,
      );
      if (next === "quit") return { kind: "left" };
    }
  }

  /** Someone whose answer crossed the change sees what happened. */
  async function reportMove(step: AskVisit): Promise<void> {
    const now = await engine?.current().catch(() => undefined);
    input.notify(
      now && now.visit !== step.visit
        ? `The question of step "${step.step}" is closed. The run is now at step "${now.step}".`
        : `The question of step "${step.step}" is closed.`,
    );
  }

  async function checkAgain(
    { step, output }: WaitVisit,
    signal: AbortSignal,
  ): Promise<"check" | "leave"> {
    const answer = await input.awaitContinue(
      `Workflow step "${step}" waits.${shown({ stdout: output, stderr: "" })}\n\nNext: when the maintainer says to check again, call \`patchmill_continue_issue_run\`.`,
      AbortSignal.any([signal, closing]),
    );
    return answer === "continue" ? "check" : "leave";
  }

  const participant: Participant = { runPrompt, ask, checkAgain };
  return {
    participant,
    /**
     * Advances the run. Only during this call can this session end a step,
     * because the caller holds the Issue lock no longer than that. So the call
     * also lasts until no late turn can come: `patchmill step` in another
     * process could otherwise run a guard before that turn.
     */
    async advance(
      next: Pick<WorkflowEngine, "advance" | "current" | "endStep">,
      signal?: AbortSignal,
    ): Promise<Advance> {
      engine = next;
      try {
        return await next.advance(signal);
      } finally {
        engine = undefined;
        await Promise.allSettled(ending);
        if (late) await Promise.race([turn.idle(), aborted(closing)]);
        late = false;
      }
    },
    /** For the step tool: only the visit of the running prompt step. */
    async agentDone(exit: string, summary: string): Promise<StepAnswer> {
      const step = running;
      if (!engine || !step) return refuse("No workflow prompt step runs now.");
      const answer = await admit(
        engine.endStep({
          visit: step.visit,
          exit,
          by: "agent",
          note: summary,
        }),
      );
      if (answer.ok) {
        // A second call in the same turn must not reach the next step.
        if (running === step) running = undefined;
        step.finish();
      }
      return answer;
    },
    /** For `/patchmill-step`: any current step. */
    async maintainerDone(exit: string, note?: string): Promise<StepAnswer> {
      const now = engine;
      if (!now && late) return refuse(TURN_PENDING);
      if (!now) return refuse("No workflow step is active.");
      const end = async () => {
        const step = await now.current();
        if (!step) return refuse("No workflow step is active.");
        return now.endStep({
          visit: step.visit,
          exit,
          by: "maintainer",
          ...(note !== undefined ? { note } : {}),
        });
      };
      return admit(end());
    },
  };
}
