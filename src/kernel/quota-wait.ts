import fs from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { sleep as realSleep } from "../process/sleep.ts";
import { errorMessage } from "./errors.ts";
import type { HumanChannel } from "./human-channel.ts";
import { launchPhase } from "./interactive-loop.ts";
import type { PhaseLaunch, PhaseLauncher, PhaseRun } from "./launch.ts";
import { readSessionEnd, type SessionEnd } from "./provider-failure.ts";
import { clockText, quotaReset } from "./quota-reset.ts";

const MARGIN_MS = 60_000;
const LONGEST_MS = 6 * 60 * 60_000;
/** Short sleeps follow the wall clock, also after the computer slept. */
const SLEEP_MS = 30_000;
const CONTINUE_PROMPT =
  "The model provider's usage limit stopped this session. Patchmill now continues it. Check which work is already done, also in subagent runs that stopped. Then continue the task, and end with the result that the task asks for.";

type Input = {
  launch: PhaseLaunch;
  launcher: PhaseLauncher;
  human?: HumanChannel;
  feedback?: string;
  guidance?: string;
  now: () => Date;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  report: (line: string) => Promise<void>;
};
/** "reset": the wait completed. "early": the maintainer chose to try now. */
type WaitEnd = "reset" | "early" | "stop" | "quit";

/**
 * Runs one phase session. While the session ends at a usage limit with a near
 * reset, waits for the reset and continues the same session. The result covers
 * all parts of the session.
 */
export async function launchWithQuotaWaits(input: Input): Promise<PhaseRun> {
  const { launch, launcher, human, report } = input;
  let run = await launchPhase(
    launch,
    launcher,
    human,
    input.feedback,
    input.guidance,
  );
  // In the planning chat, the maintainer can send the message again.
  if (human && launch.phase === "planning") return run;

  let end: SessionEnd | undefined;
  while (endedWithoutResult(run)) {
    if (!end) {
      end = await readSessionEnd(launch.sessionDir);
      run = withFailure(run, end);
    }
    const until = waitEnd(end, input.now());
    if (!until) return run;
    await report(
      `The model provider's usage limit is reached. Patchmill waits until ${clockText(until)} and then continues the same session.`,
    );
    const waited = await waitForReset(input, until);
    if (waited === "stop") return run;
    if (waited === "quit") return abortedRun(run);
    await report("Patchmill continues the session.");

    const limited = run;
    let next: PhaseRun;
    try {
      next = await continueSession(input, end.sessionFile!);
    } catch (error) {
      if (launch.signal?.aborted) return abortedRun(run);
      await report(`The session could not continue: ${errorMessage(error)}`);
      return limited;
    }
    const all = [...(run.stalls ?? []), ...(next.stalls ?? [])];
    const stalls = all.length ? { stalls: all } : {};
    run = { ...next, ...stalls };
    if (!endedWithoutResult(next)) return run;

    const before = end;
    end = await readSessionEnd(launch.sessionDir);
    if (sameEnd(before, end)) {
      const reason =
        next.result.ok || next.result.missing
          ? `see ${launch.logPath}`
          : next.result.reason;
      await report(`The session could not continue: ${reason}`);
      return { ...limited, ...stalls };
    }
    run = withFailure(run, end);
    if (
      waited === "reset" &&
      end.failure?.kind === "quota" &&
      end.lastReplyAt === before.lastReplyAt
    ) {
      await report(
        "The usage limit is reached again without progress. Patchmill does not wait again.",
      );
      return run;
    }
  }
  return run;
}

/** No valid result, and Patchmill did not stop the session itself. */
function endedWithoutResult({ result, session, stallBlock }: PhaseRun) {
  return (
    !result.ok &&
    !session.aborted &&
    !session.timedOut &&
    stallBlock === undefined
  );
}

/** Keeps the failure that Patchmill read: the session file can change later. */
const withFailure = (run: PhaseRun, { failure }: SessionEnd): PhaseRun =>
  failure ? { ...run, providerFailure: failure } : run;

const sameEnd = (a: SessionEnd, b: SessionEnd) =>
  a.failedAt === b.failedAt && a.lastReplyAt === b.lastReplyAt;

/** The end of the wait, or null when a wait cannot help. */
function waitEnd({ failure }: SessionEnd, now: Date): Date | null {
  if (failure?.kind !== "quota") return null;
  const reset = quotaReset(failure.message, now);
  return reset && reset.getTime() - now.getTime() <= LONGEST_MS
    ? new Date(reset.getTime() + MARGIN_MS)
    : null;
}

async function waitForReset(input: Input, until: Date): Promise<WaitEnd> {
  const { human, launch, now, sleep = realSleep } = input;
  const answered = new AbortController();
  const stopped = AbortSignal.any([
    answered.signal,
    ...(launch.signal ? [launch.signal] : []),
  ]);
  const remaining = () => until.getTime() - now().getTime();
  const timer = async () => {
    for (;;) {
      const ms = remaining();
      if (stopped.aborted || ms <= 0) return;
      await sleep(Math.min(ms, SLEEP_MS), stopped);
    }
  };
  let end: WaitEnd = "reset";
  if (human && remaining() > 0) {
    const over = new AbortController();
    const timing = timer().finally(() => over.abort());
    try {
      const answer = await human.awaitQuotaReset({
        until,
        signal: over.signal,
      });
      if (answer !== "continue") end = answer;
      else if (!over.signal.aborted) end = "early";
    } finally {
      answered.abort();
      await timing;
    }
  } else await timer();
  return launch.signal?.aborted ? "quit" : end;
}

async function continueSession(
  { launch, launcher, human }: Input,
  sessionFile: string,
) {
  if (human)
    return human.resumeImplementation(
      { ...launch, appendLogs: true },
      CONTINUE_PROMPT,
    );
  // Without its file, Pi would start a new session that has no task.
  await fs.access(sessionFile);
  const promptPath = join(
    dirname(resolve(launch.worktree, launch.promptPath)),
    "quota-continue.md",
  );
  await fs.writeFile(promptPath, `${CONTINUE_PROMPT}\n`);
  return launcher({
    ...launch,
    promptPath,
    appendLogs: true,
    sessionFile,
  });
}

function abortedRun(run: PhaseRun): PhaseRun {
  return {
    ...run,
    session: { exitCode: null, timedOut: false, aborted: true },
  };
}
