import { join, resolve } from "node:path";
import { errorMessage } from "../kernel/errors.ts";
import { newRunId } from "../kernel/names.ts";
import type { WorkflowState } from "../kernel/workflow-state.ts";
import type { EventLedger, RunnerIdentity } from "../ledger/types.ts";
import type { CommandRunner } from "../process/command.ts";
import type { EndStatus, Step, StepExit, Target } from "./definition.ts";
import {
  described,
  failureText,
  outputOf,
  scriptFailure,
  shown,
  thrown,
  type Failure,
} from "./engine-text.ts";
import type { Participant } from "./participant.ts";
import { promptText } from "./prompt-text.ts";
import { requestsFolder, serveRequests, type StepRequest } from "./requests.ts";
import {
  readSets,
  resolveCwd,
  runScript,
  type ScriptResult,
} from "./script.ts";
import { openSnapshot, takeSnapshot, type Snapshot } from "./snapshot.ts";
import {
  archiveRunState,
  findRunState,
  readRunState,
  runDir,
  runStarted,
  sendEvents,
  sendStatus,
  writeRunState,
  type EndedBy,
  type HistoryEntry,
  type WorkflowRunState,
} from "./state.ts";
import { changeStep, isFinal, restartRun, stopRun } from "./transitions.ts";

export type StepAnswer =
  | { ok: true; now: string }
  | { ok: false; reason: string };
export type EndStep = {
  visit: number;
  exit: string;
  by: "agent" | "maintainer";
  note?: string;
  request?: string;
};
export type SetStep = {
  visit: number;
  step: string;
  note?: string;
  request?: string;
};
export type CurrentStep = {
  runId: string;
  step: string;
  visit: number;
  kind: Step["kind"];
  /** Without `keep_waiting` exits. */
  exits: string[];
};
export type Advance =
  | { kind: "waiting"; step: string }
  | { kind: "stopped"; step: string; reason: string }
  | { kind: "ended"; status: EndStatus }
  | { kind: "paused"; step: string };

/** The caller holds the Issue lock during every call. */
export type WorkflowEngine = {
  /** Starts a run, unless a run of this workflow is not finished. */
  start(workflow: string): Promise<void>;
  /** Runs steps until the run waits, stops, ends, or pauses. */
  advance(signal?: AbortSignal): Promise<Advance>;
  /** The current step, its visit, and its exits. */
  current(): Promise<CurrentStep | undefined>;
  endStep(request: EndStep): Promise<StepAnswer>;
  setStep(request: SetStep): Promise<StepAnswer>;
  /** Applies a request once, also when an earlier process already did. */
  settle(request: StepRequest): Promise<StepAnswer>;
};

/** A function runs only when a step or a start needs the fact. */
type Fact = string | (() => Promise<string>);
const factText = async (fact: Fact) =>
  typeof fact === "string" ? fact : fact();

export type WorkflowEngineInput = {
  /** The workflow folder of the issue: `state.json` and one folder per run. */
  dir: string;
  /** The main checkout. */
  repoRoot: string;
  issue?: number;
  facts: {
    host: string;
    repo: Fact;
    base: Fact;
  };
  /** Changes only the text that an agent gets. */
  interactive: boolean;
  participant: Participant;
  runner: CommandRunner;
  ledger?: EventLedger;
  workflowState: WorkflowState;
  /** From `trustedAuthors` of the config, to mark comments in prompts. */
  trusted: string[];
  runnerIdentity: RunnerIdentity;
  timeoutMinutes: number;
  now: () => Date;
  report: (line: string) => void;
};

/** What the work on one visit asks the engine to do. */
type Outcome =
  | { kind: "exit"; exit: StepExit; by: EndedBy; values?: Values }
  | ({ kind: "stop" } & Failure)
  /** The same visit again, or the next one after a change by a request. */
  | { kind: "again" }
  | { kind: "waiting" }
  | { kind: "paused" }
  /** Pauses the run, also when a request moved it to another step. */
  | { kind: "unsettled" };
type Values = Record<string, string>;
type Taken = { ok: true; now: string } | ({ ok: false } & Failure);
type Work = {
  state: WorkflowRunState;
  snapshot: Snapshot;
  /** Why the maintainer's last answer to this visit was refused. */
  refused?: string;
  signal: AbortSignal;
};
type StepOf<K extends Step["kind"]> = Extract<Step, { kind: K }>;

export function createWorkflowEngine(
  input: WorkflowEngineInput,
): WorkflowEngine {
  const { dir, repoRoot, participant, report } = input;
  const requestsDir = requestsFolder(dir);
  type Active = {
    visit: number;
    stop: AbortController;
    /** Resolves when the work is over. False: an old turn can still start. */
    work: PromiseWithResolvers<boolean>;
  };
  /** The visit that `advance` works on now. */
  let active: Active | undefined;
  /** The work that is not over yet, also after its visit has ended. */
  let working: Active | undefined;
  /** The loop goes on only after these exits of the maintainer are decided. */
  let holding: Promise<unknown> = Promise.resolve();
  let advancing = false;
  let pause: AbortSignal | undefined;

  // One queue orders every change, so a check of the visit stays true until
  // the write, also while a guard runs.
  let queue: Promise<unknown> = Promise.resolve();
  function inOrder<T>(work: () => Promise<T>): Promise<T> {
    const result = queue.then(work);
    queue = result.catch(() => {});
    return result;
  }

  async function mustRead(): Promise<WorkflowRunState> {
    const state = await readRunState(dir);
    if (!state) throw new Error(`No workflow run in ${dir}`);
    return state;
  }

  async function save(state: WorkflowRunState): Promise<void> {
    await writeRunState(dir, state);
    await send();
  }

  /** Never throws: the state is stored, and the next entry sends the rest. */
  async function send(): Promise<void> {
    const { ledger, workflowState } = input;
    for (const work of [
      async () => (ledger ? sendEvents(dir, ledger) : []),
      () => sendStatus(dir, workflowState),
    ])
      for (const warning of await work().catch((error: unknown) => [
        errorMessage(error),
      ]))
        report(`Warning: ${warning}`);
  }

  const open = (state: WorkflowRunState) =>
    openSnapshot({
      repoRoot,
      dir: filesDir(state.runId),
      workflow: state.workflow,
      host: input.facts.host,
      commit: state.commit,
      digest: state.digest,
    });
  const filesDir = (runId: string) => join(runDir(dir, runId), "files");

  /** What a script and a `cwd` can use. */
  async function environment(
    state: WorkflowRunState,
    snapshot: Snapshot,
    values: Values,
  ): Promise<Values> {
    const { host, repo, base } = input.facts;
    return prefixed({
      ...values,
      WORKFLOW: snapshot.workflowDir,
      SCRIPTS: snapshot.scriptsDir,
      ...(state.issue !== undefined ? { ISSUE: String(state.issue) } : {}),
      RUN_ID: state.runId,
      RUN_DIR: runDir(dir, state.runId),
      HOST: host,
      REPO: await factText(repo),
      BASE: await factText(base),
    });
  }

  async function runText(
    state: WorkflowRunState,
    text: string,
    cwd: string | undefined,
    values: Values,
    signal: AbortSignal | undefined,
  ): Promise<ScriptResult> {
    // Before each script, because an earlier one can have changed the copy.
    const env = await environment(state, await open(state), values);
    return runScript({
      runner: input.runner,
      text,
      cwd: await resolveCwd(cwd, repoRoot, env),
      env,
      timeoutMinutes: input.timeoutMinutes,
      ...(signal ? { signal } : {}),
    });
  }

  /** Runs the guard and takes the exit. Call it inside `inOrder`. */
  async function take(
    work: Pick<Work, "state" | "snapshot">,
    chosen: {
      exit: StepExit;
      target: Target;
      by: EndedBy;
      values?: Values;
      note?: string;
      request?: string;
    },
  ): Promise<Taken> {
    const { state } = work;
    const { exit, target, by, note, request, values = {} } = chosen;
    if (exit.guard !== undefined) {
      const step = stepOf(work);
      let refusal: Failure | undefined;
      try {
        const result = await runText(
          state,
          exit.guard,
          "cwd" in step ? step.cwd : undefined,
          { ...state.values, ...values },
          pause,
        );
        refusal = scriptFailure(result);
        if (result.kind === "exited" && result.code !== 0)
          refusal = {
            reason: `it exited with code ${result.code}.`,
            output: shown(result),
          };
      } catch (error) {
        refusal = thrown(error);
      }
      if (refusal !== undefined)
        return {
          ...refusal,
          ok: false,
          reason: `The guard refused the exit "${exit.name}" of step "${state.step}": ${refusal.reason}`,
        };
    }
    return change(
      state,
      {
        step: state.step,
        visit: state.visit,
        exit: exit.name,
        target,
        by,
        at: input.now().toISOString(),
        ...(note !== undefined ? { note } : {}),
        guard: exit.guard === undefined ? "none" : "passed",
        ...(request !== undefined ? { request } : {}),
      },
      values,
    );
  }

  async function change(
    state: WorkflowRunState,
    entry: HistoryEntry,
    values?: Values,
  ): Promise<StepAnswer> {
    const next = changeStep(state, entry, input.runnerIdentity, values);
    await writeRunState(dir, next);
    if (active?.visit === state.visit) {
      const { stop } = active;
      active = undefined;
      // An agent that ended its own step finishes its turn.
      if (entry.by !== "agent") stop.abort();
    }
    await send();
    return { ok: true, now: described(entry.target) };
  }

  /** Stops the work on this and earlier visits, so a guard checks a final result. */
  function endAfterWork(request: EndStep): Promise<StepAnswer> {
    const result = holding.then(async () => {
      for (;;) {
        if (working?.visit === request.visit) working.stop.abort();
        // Outside the queue, because the agent's last call can wait in it.
        if (working && !(await working.work.promise))
          return refuse(
            "The agent's turn can still start, so the guard did not run. Nothing changed. The run pauses.",
          );
        // In the queue no work can start, so this check stays true for the guard.
        const answer = await inOrder(async () =>
          working ? undefined : endNow(request),
        );
        if (answer) return answer;
      }
    });
    holding = result.catch(() => {});
    return result;
  }

  /** The state for a request, or why the request changes nothing. */
  async function requested(
    visit: number,
  ): Promise<{ state: WorkflowRunState; snapshot: Snapshot } | string> {
    const state = await readRunState(dir);
    if (!state) return "There is no workflow run.";
    if (state.visit !== visit)
      return `Visit ${visit} is over. The run is at step "${state.step}", visit ${state.visit}. Nothing changed.`;
    try {
      return { state, snapshot: await open(state) };
    } catch (error) {
      return errorMessage(error);
    }
  }

  const refuse = (reason: string): StepAnswer => ({ ok: false, reason });

  /** True when the maintainer's exit has a guard that work could mislead. */
  async function mustStopWork({ visit, exit, by }: EndStep): Promise<boolean> {
    if (by !== "maintainer") return false;
    const found = await requested(visit);
    if (typeof found === "string") return false;
    const step = stepOf(found);
    // An open question changes nothing that a guard could check.
    const onlyAsks =
      step.kind === "ask" && (!working || working.visit === visit);
    return (
      !onlyAsks &&
      step.exits.some((other) => other.name === exit && other.guard)
    );
  }

  const endStep = async (request: EndStep): Promise<StepAnswer> =>
    (await mustStopWork(request))
      ? endAfterWork(request)
      : inOrder(() => endNow(request));

  /** Call it inside `inOrder`. */
  async function endNow(request: EndStep): Promise<StepAnswer> {
    const found = await requested(request.visit);
    if (typeof found === "string") return refuse(found);
    const { state } = found;
    if (
      state.status.kind === "ended" ||
      (request.by === "agent" && state.status.kind !== "active")
    )
      return refuse(
        `Step "${state.step}" is over. Nothing changed. Start the run again, or use patchmill step set.`,
      );
    const exits = stepOf(found).exits;
    const exit = exits.find((other) => other.name === request.exit);
    if (!exit || exit.target === "keep-waiting")
      return refuse(
        `Step "${state.step}" has no exit "${request.exit}" to choose. Exits: ${exitNames(exits).join(", ")}.`,
      );
    const { by, note, request: id } = request;
    const taken = await take(found, {
      exit,
      target: exit.target,
      by,
      ...(note !== undefined ? { note } : {}),
      ...(id !== undefined ? { request: id } : {}),
    });
    return taken.ok ? taken : refuse(failureText(taken));
  }

  const setStep = (request: SetStep) =>
    inOrder(async (): Promise<StepAnswer> => {
      const found = await requested(request.visit);
      if (typeof found === "string") return refuse(found);
      const { state, snapshot } = found;
      const ids = snapshot.definition.steps.map((step) => step.id);
      if (!ids.includes(request.step))
        return refuse(`No step "${request.step}". Steps: ${ids.join(", ")}.`);
      return change(state, {
        step: state.step,
        visit: state.visit,
        target: { goto: request.step },
        by: "maintainer",
        at: input.now().toISOString(),
        ...(request.note !== undefined ? { note: request.note } : {}),
        guard: "skipped",
        ...(request.request !== undefined ? { request: request.request } : {}),
      });
    });

  async function settle(request: StepRequest): Promise<StepAnswer> {
    const run = await findRunState(dir, request.runId);
    const made = run?.history.find(
      (entry) =>
        entry.request !== undefined && entry.request === request.request,
    );
    if (made) return { ok: true, now: described(made.target) };
    const current = await readRunState(dir);
    if (current?.runId !== request.runId)
      return refuse(`Run ${request.runId} is over. Nothing changed.`);
    return request.kind === "end" ? endStep(request) : setStep(request);
  }

  async function runCheck(
    step: StepOf<"run" | "wait">,
    work: Work,
  ): Promise<Outcome> {
    const { state, signal } = work;
    const result = await runText(
      state,
      step.script,
      step.cwd,
      state.values,
      signal,
    );
    if (result.kind === "aborted") return { kind: "again" };
    for (const text of [result.stdout, result.stderr])
      for (const line of text.split("\n")) if (line.trim()) report(line);
    const failure = scriptFailure(result);
    if (failure !== undefined || result.kind !== "exited")
      return { kind: "stop", ...(failure ?? { reason: "" }) };
    const exit = step.exits.find((other) => other.code === result.code);
    if (!exit)
      return {
        kind: "stop",
        reason: `the script exited with code ${result.code}, which the step does not list.`,
        output: shown(result),
      };
    if (exit.target === "keep-waiting") {
      const { runId, visit } = state;
      const answer = await participant.checkAgain(
        { runId, step: step.id, visit, output: outputOf(result) },
        signal,
      );
      return { kind: answer === "check" ? "again" : "waiting" };
    }
    const { values, missing } = readSets(step.sets, result.stdout);
    if (result.code === 0 && missing.length > 0)
      return {
        kind: "stop",
        reason: `the script printed no value for ${missing.join(", ")}.`,
        output: shown(result),
      };
    return { kind: "exit", exit, by: "script", values };
  }

  async function runPrompt(
    step: StepOf<"prompt">,
    { state, snapshot, signal }: Work,
  ): Promise<Outcome> {
    const { runId, visit } = state;
    const cwd = await resolveCwd(
      step.cwd,
      repoRoot,
      await environment(state, snapshot, state.values),
    );
    const skill =
      step.skill === undefined ? {} : { skill: resolve(repoRoot, step.skill) };
    const text = promptText({
      step: { ...step, ...skill },
      cwd,
      values: state.values,
      history: state.history,
      ...(state.issue !== undefined
        ? { issue: await input.workflowState.issue(state.issue) }
        : {}),
      trusted: input.trusted,
      interactive: input.interactive,
    });
    if (signal.aborted) return { kind: "again" };
    const end = await participant.runPrompt(
      {
        runId,
        step: step.id,
        visit,
        text,
        cwd,
        ...skill,
        sessionDir: join(runDir(dir, runId), "sessions", String(visit)),
        requestsDir,
        ended: () => active?.visit !== visit,
      },
      signal,
    );
    if (end.kind === "unsettled") return { kind: "unsettled" };
    if (end.kind === "left") return { kind: "paused" };
    if (end.kind === "failed") return { ...end, kind: "stop" };
    return {
      kind: "stop",
      reason: "the agent's session ended without an exit.",
    };
  }

  async function ask(
    step: StepOf<"ask">,
    { state, refused, signal }: Work,
  ): Promise<Outcome> {
    const answer = await participant.ask(
      {
        runId: state.runId,
        step: step.id,
        visit: state.visit,
        question: step.question,
        options: step.exits.map((exit) => ({
          exit: exit.name,
          label: exit.label!,
        })),
        ...(step.unattended !== undefined
          ? { unattended: step.unattended }
          : {}),
        ...(refused !== undefined ? { refused } : {}),
      },
      signal,
    );
    if (answer.kind === "left") return { kind: "paused" };
    if (answer.kind === "no-answer")
      return {
        kind: "stop",
        reason: `nobody can answer its question: ${step.question}`,
      };
    const exit = step.exits.find((other) => other.name === answer.exit);
    return exit
      ? { kind: "exit", exit, by: answer.by }
      : { kind: "stop", reason: `it has no exit "${answer.exit}".` };
  }

  async function workOn(work: Work): Promise<Outcome> {
    const step = stepOf(work);
    if (step.kind === "prompt") return runPrompt(step, work);
    if (step.kind === "ask") return ask(step, work);
    return runCheck(step, work);
  }

  async function loop(): Promise<Advance> {
    let refused: { visit: number; reason: string } | undefined;
    let reported: number | undefined;
    for (;;) {
      const stop = new AbortController();
      const work = Promise.withResolvers<boolean>();
      const state = await inOrder(async () => {
        const now = await mustRead();
        active = working = { visit: now.visit, stop, work };
        return now;
      });
      const { status, step, visit } = state;
      if (status.kind === "ended")
        return { kind: "ended", status: status.status };
      if (status.kind === "stopped")
        return { kind: "stopped", step, reason: failureText(status) };
      if (pause?.aborted) return { kind: "paused", step };
      const signal = pause
        ? AbortSignal.any([pause, stop.signal])
        : stop.signal;
      let outcome: Outcome;
      let snapshot: Snapshot | undefined;
      try {
        snapshot = await open(state);
        if (reported !== visit) report(`Step "${step}"`);
        reported = visit;
        outcome = await workOn({
          state,
          snapshot,
          signal,
          ...(refused?.visit === visit ? { refused: refused.reason } : {}),
        });
      } catch (error) {
        outcome = { kind: "stop", ...thrown(error) };
      }
      if (outcome.kind !== "unsettled") working = undefined;
      work.resolve(outcome.kind !== "unsettled");
      await holding;
      const result = await inOrder(async (): Promise<Advance | undefined> => {
        const now = await mustRead();
        if (outcome.kind === "unsettled" && now.status.kind === "active")
          return { kind: "paused", step: now.step };
        // A request ended or moved the step during the work.
        if (now.visit !== visit || now.status.kind !== "active") return;
        if (pause?.aborted) return { kind: "paused", step };
        // The guard of the maintainer's exit refused it. The step goes on.
        if (stop.signal.aborted && outcome.kind !== "exit") return;
        if (outcome.kind === "waiting" || outcome.kind === "paused")
          return { kind: outcome.kind, step };
        if (outcome.kind === "stop") {
          await stopHere(now, outcome);
        } else if (outcome.kind === "exit" && snapshot) {
          const { exit, by, values } = outcome;
          if (exit.target === "keep-waiting") return;
          const answer = await take(
            { state: now, snapshot },
            { exit, target: exit.target, by, ...(values ? { values } : {}) },
          );
          if (answer.ok) return;
          if (pause?.aborted) return { kind: "paused", step };
          if (by === "maintainer")
            refused = { visit, reason: failureText(answer) };
          else await stopHere(now, answer);
        }
        return undefined;
      });
      if (result) return result;
    }
  }

  async function stopHere(
    state: WorkflowRunState,
    { reason, output }: Failure,
  ) {
    const failure = {
      reason: `Step "${state.step}" stopped: ${reason}`,
      ...(output ? { output } : {}),
    };
    report(failureText(failure));
    await save(stopRun(state, failure));
  }

  return {
    async start(workflow) {
      await inOrder(async () => {
        const old = await readRunState(dir);
        if (old && !isFinal(old)) {
          if (old.workflow === workflow) return;
          throw new Error(
            `Run ${old.runId} of workflow "${old.workflow}" is not finished.`,
          );
        }
        // The old status goes out before a new run hides it.
        if (old) await send();
        const now = input.now();
        const runId = newRunId(now);
        const snapshot = await takeSnapshot({
          runner: input.runner,
          repoRoot,
          base: await factText(input.facts.base),
          workflow,
          host: input.facts.host,
          dir: filesDir(runId),
        });
        if (old) await archiveRunState(dir);
        await save(
          runStarted(
            {
              version: 1,
              runId,
              ...(input.issue !== undefined ? { issue: input.issue } : {}),
              workflow,
              commit: snapshot.commit,
              digest: snapshot.digest,
              step: snapshot.definition.steps[0]!.id,
              visit: 1,
              entries: {},
              values: {},
              status: { kind: "active" },
              history: [],
              nextEvent: 1,
              startedAt: now.toISOString(),
              unsentEvents: [],
              statusSent: false,
            },
            input.runnerIdentity,
          ),
        );
      });
    },

    async advance(signal) {
      if (advancing) throw new Error("The workflow run already advances.");
      advancing = true;
      pause = signal;
      try {
        const before = await inOrder(async () => {
          const state = await mustRead();
          // Entering a run sets In Progress, also when someone changed it.
          if (state.status.kind === "active")
            await writeRunState(dir, { ...state, statusSent: false });
          await send();
          return state;
        });
        const stopServer = await serveRequests(requestsDir, settle, report);
        try {
          await inOrder(async () => {
            const state = await mustRead();
            if (
              state.status.kind !== "active" &&
              !isFinal(state) &&
              // Not a run that an old request stopped just now.
              state.history.length === before.history.length
            )
              await save(restartRun(state));
          });
          return await loop();
        } finally {
          working?.work.resolve(true);
          active = working = undefined;
          await stopServer();
          await inOrder(async () => {});
        }
      } finally {
        pause = undefined;
        advancing = false;
      }
    },

    async current() {
      const state = await readRunState(dir);
      if (!state) return undefined;
      const step = stepOf({ state, snapshot: await open(state) });
      return {
        runId: state.runId,
        step: step.id,
        visit: state.visit,
        kind: step.kind,
        exits: exitNames(step.exits),
      };
    },
    endStep,
    setStep,
    settle,
  };
}

function stepOf({ state, snapshot }: Pick<Work, "state" | "snapshot">): Step {
  const step = snapshot.definition.steps.find(
    (other) => other.id === state.step,
  );
  if (!step) throw new Error(`The workflow has no step "${state.step}".`);
  return step;
}

const exitNames = (exits: StepExit[]) =>
  exits
    .filter((exit) => exit.target !== "keep-waiting")
    .map((exit) => exit.name);

const prefixed = (values: Values): Values =>
  Object.fromEntries(
    Object.entries(values).map(([name, value]) => [`PATCHMILL_${name}`, value]),
  );
