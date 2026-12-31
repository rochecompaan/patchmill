import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type {
  HumanChannel,
  Wait,
  BlockAnswer,
} from "../kernel/human-channel.ts";
import type { PhaseLaunch, PhaseRun } from "../kernel/launch.ts";
import type { AgentResult } from "../kernel/result.ts";
import type {
  RunSnapshot,
  RunWait,
  WaitTracker,
} from "../kernel/run-snapshot.ts";
import {
  createSupervisorRequestReader,
  type SupervisorRequestReader,
} from "./supervisor-requests.ts";
import type { RunOnceOutcome } from "../kernel/run-once.ts";
import { costLine } from "../kernel/pi-cost.ts";
import { QUESTION_CLOSED_STATUS } from "../kernel/pi-rpc-protocol.ts";
import { clockText } from "../kernel/quota-reset.ts";
import { finishRetro, type RetroScope } from "../kernel/retro-record.ts";
import { retroInstructions } from "../kernel/retro-session.ts";
import { claimConsoleRetro, type ConsoleRetro } from "./retro-offer.ts";
import type { WorkerLauncher } from "./worker-launcher.ts";
import type { ConsoleSession } from "./planning-usage.ts";
import { collectPlanningDialogFacts } from "./planning-dialog-facts.ts";
import { PlanningConversation } from "./planning-conversation.ts";
import { progressLabel, type RunStatus } from "./run-status.ts";
import {
  aborted as untilAborted,
  consoleWorkflow,
  type ConsoleWorkflow,
  type ParentTurn,
} from "./workflow-participant.ts";
import {
  describeRunEnd,
  summaryOf,
  type EndedRun,
  type RunEndInput,
} from "./run-end.ts";

export type StartRun = (
  issue: number | undefined,
  channel: HumanChannel,
  observe: (s: RunSnapshot) => void,
) => Promise<RunOnceOutcome>;
/** The run waits for the maintainer's answer to a blocked worker. */
export type GuidanceWait = {
  kind: "guidance";
  question: string;
  message: string;
};
/** A workflow step waits until the maintainer says to continue. */
export type StepWait = { kind: "step"; message: string };
export type ConsoleWait = Wait | StepWait | GuidanceWait;
type PendingWait =
  | {
      kind: "continue";
      wait: Wait | StepWait;
      resolve: (answer: "continue" | "quit") => void;
    }
  | {
      kind: "guidance";
      wait: GuidanceWait;
      resolve: (answer: BlockAnswer) => void;
    };
export type ConsoleStatus = {
  snapshot?: RunSnapshot;
  worker?: { id: string; state: string };
  waiting?: ConsoleWait;
  estimatedCost?: string;
  ended?: EndedRun;
};
type Dependencies = {
  pi: Pick<ExtensionAPI, "sendUserMessage" | "sendMessage">;
  session?: ConsoleSession;
  workers: WorkerLauncher;
  startRun: StartRun;
  runStatus?: Pick<RunStatus, "show" | "clear">;
  /** Post the end-of-run message. The Web session posts its own closing line. */
  announceRunEnd?: boolean;
  /** Called with each described run end, also when no message is posted. */
  onRunEnd?: (ended: EndedRun) => void;
  /** Without it, no Retro is offered. */
  retro?: ConsoleRetro;
  /** The UI select dialog. Without it, a draft pull request stays a draft. */
  select?: (
    title: string,
    options: string[],
    opts?: { signal?: AbortSignal },
  ) => Promise<string | undefined>;
  /** Without it, the console runs no workflow steps. */
  workflow?: {
    pi: Pick<ExtensionAPI, "getActiveTools" | "setActiveTools">;
    turn: ParentTurn;
    setStatus(key: string, text: string | undefined): void;
  };
  /** Whether chat replies and dialogs require the terminal console. Default true. */
  terminalOnly?: boolean;
  /** Clock for wait timestamps. */
  now?: () => Date;
  /** Read-only pending supervisor request scanner for active workers. */
  listPendingSupervisorRequests?: SupervisorRequestReader;
  /** Interval for polling pending supervisor requests while a worker is active. */
  supervisorPollMs?: number;
};
export const MARK_READY = "Mark ready for review";
export const KEEP_DRAFT = "Keep as draft";
export const TRY_NOW = "Try now";
export const STOP_RUN = "Stop at Needs Info";
const aborted: PhaseRun = {
  result: { ok: false, reason: "Console shut down." },
  session: { exitCode: null, timedOut: false, aborted: true },
};

/** Owns the chat-side rendezvous points for one Issue run. */
export class ConsoleController implements HumanChannel {
  readonly terminalOnly: boolean;
  /** Runs the prompt and ask steps of a workflow in this session. */
  readonly workflow: ConsoleWorkflow | undefined;
  private deps: Dependencies;
  private now: () => Date;
  private listPendingSupervisorRequests: SupervisorRequestReader;
  private supervisorPollMs: number;
  private active: Promise<void> | undefined;
  private snapshot: RunSnapshot | undefined;
  private ended: EndedRun | undefined;
  private retroScope: RetroScope | undefined;
  /** The offer is answered: a claim ran or found an existing Retro. */
  private retroHandled = false;
  private planning: PlanningConversation;
  /** The one open wait, with its status payload and its resolver. */
  private pending: PendingWait | undefined;
  private next: ((message: string) => void) | undefined;
  private closing = false;
  /** Dismisses a pending readiness dialog when the controller closes. */
  private dialogs = new AbortController();
  private shutdownPromise: Promise<void> | undefined;
  private waitTracker: WaitTracker | undefined;
  private waitSeq = 0;
  private consoleWaits = new Set<string>();
  private questionWaitId: string | undefined;
  private lastTurnStopReason: string | undefined;
  private supervisorWaits = new Map<string, string>();
  private supervisorWorkerId: string | undefined;
  private repliedSupervisorIds = new Set<string>();
  private scanEpoch = 0;
  private supervisorTimer: ReturnType<typeof setInterval> | undefined;
  private supervisorScanInFlight = false;
  constructor(deps: Dependencies) {
    this.deps = deps;
    this.terminalOnly = deps.terminalOnly ?? true;
    this.now = deps.now ?? (() => new Date());
    this.listPendingSupervisorRequests =
      deps.listPendingSupervisorRequests ?? createSupervisorRequestReader();
    this.supervisorPollMs = deps.supervisorPollMs ?? 1000;
    this.planning = new PlanningConversation(deps.pi, deps.session);
    this.workflow = deps.workflow && this.createWorkflow(deps.workflow);
  }
  private createWorkflow(
    input: NonNullable<Dependencies["workflow"]>,
  ): ConsoleWorkflow {
    const { pi, select } = this.deps;
    return consoleWorkflow({
      pi: {
        sendUserMessage: (...args) => pi.sendUserMessage(...args),
        getActiveTools: () => input.pi.getActiveTools(),
        setActiveTools: (names) => input.pi.setActiveTools(names),
      },
      turn: input.turn,
      select: (title, options, opts) =>
        this.withDialogWait("Workflow question", async () =>
          select?.(title, options, opts),
        ),
      awaitContinue: (message, signal) => this.awaitStep(message, signal),
      setStatus: (key, text) => input.setStatus(key, text),
      notify: (line) => this.notify(line),
      closing: this.dialogs.signal,
    });
  }
  setWaitTracker(tracker: WaitTracker | undefined): void {
    this.stopSupervisorPolling();
    this.scanEpoch++;
    if (this.waitTracker) {
      for (const id of this.consoleWaits) this.waitTracker.close(id);
    }
    this.consoleWaits.clear();
    this.questionWaitId = undefined;
    this.supervisorWaits.clear();
    this.repliedSupervisorIds.clear();
    this.supervisorWorkerId = undefined;
    this.waitTracker = tracker;
    this.waitSeq = 0;
    if (tracker && this.deps.workers.active()) {
      this.startSupervisorPolling();
    }
  }
  async withDialogWait<T>(reason: string, fn: () => Promise<T>): Promise<T> {
    const tracker = this.waitTracker;
    if (!tracker) return fn();
    const id = `${tracker.runId}:dialog:${++this.waitSeq}`;
    this.openConsoleWait({
      id,
      kind: "dialog",
      reason,
      startedAt: this.now().toISOString(),
      terminalOnly: this.terminalOnly,
    });
    try {
      return await fn();
    } finally {
      this.closeConsoleWait(id);
    }
  }
  onAgentStart(): void {
    this.lastTurnStopReason = undefined;
    this.closeQuestionWait();
  }
  onAgentEnd(
    messages: readonly { role?: unknown; stopReason?: unknown }[] | undefined,
  ): void {
    if (!messages) return;
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i];
      if (message?.role === "assistant") {
        this.lastTurnStopReason =
          typeof message.stopReason === "string"
            ? message.stopReason
            : undefined;
        return;
      }
    }
  }
  onAgentSettled(event: { aborted?: boolean }): void {
    if (
      event.aborted ||
      !this.waitTracker ||
      !this.planning.launch ||
      this.lastTurnStopReason === "error" ||
      this.lastTurnStopReason === "aborted" ||
      this.consoleWaits.size > 0 ||
      this.pending ||
      this.questionWaitId
    )
      return;
    const id = `${this.waitTracker.runId}:question:${++this.waitSeq}`;
    this.questionWaitId = id;
    this.openConsoleWait({
      id,
      kind: "question",
      reason: "Question",
      startedAt: this.now().toISOString(),
      terminalOnly: this.terminalOnly,
    });
  }
  onSupervisorRequest(
    details:
      | {
          id?: unknown;
          requestId?: unknown;
          runId?: unknown;
          expectsReply?: unknown;
        }
      | undefined,
  ): void {
    this.syncSupervisorWorker();
    const tracker = this.waitTracker;
    const activeWorkerId = this.supervisorWorkerId;
    if (
      !tracker ||
      !activeWorkerId ||
      !details ||
      details.expectsReply === false ||
      details.runId !== activeWorkerId
    )
      return;
    const requestId =
      typeof details.requestId === "string" && details.requestId
        ? details.requestId
        : typeof details.id === "string" && details.id
          ? details.id
          : undefined;
    if (
      !requestId ||
      this.repliedSupervisorIds.has(requestId) ||
      this.supervisorWaits.has(requestId)
    )
      return;
    const waitId = `${tracker.runId}:supervisor:${requestId}`;
    this.supervisorWaits.set(requestId, waitId);
    this.openConsoleWait({
      id: waitId,
      kind: "supervisor",
      reason: "Worker needs a decision",
      startedAt: this.now().toISOString(),
      terminalOnly: this.terminalOnly,
    });
  }
  onSupervisorToolResult(event: {
    toolName?: string | undefined;
    isError?: boolean | undefined;
    details?: Record<string, unknown> | undefined;
    input?: Record<string, unknown> | undefined;
  }): void {
    if (event.toolName !== "subagent_reply" || event.isError) return;
    const replyTo =
      typeof event.details?.replyTo === "string" && event.details.replyTo
        ? event.details.replyTo
        : typeof event.input?.replyTo === "string" && event.input.replyTo
          ? event.input.replyTo
          : undefined;
    if (!replyTo) return;
    this.syncSupervisorWorker();
    this.repliedSupervisorIds.add(replyTo);
    this.scanEpoch++;
    const waitId = this.supervisorWaits.get(replyTo);
    if (waitId) {
      this.supervisorWaits.delete(replyTo);
      this.closeConsoleWait(waitId);
    }
  }
  async reconcileSupervisorRequests(): Promise<void> {
    this.syncSupervisorWorker();
    const tracker = this.waitTracker;
    const workerId = this.supervisorWorkerId;
    if (!tracker || !workerId || this.supervisorScanInFlight) return;
    const epoch = this.scanEpoch;
    this.supervisorScanInFlight = true;
    try {
      const pending = await this.listPendingSupervisorRequests(workerId);
      if (
        this.scanEpoch !== epoch ||
        this.waitTracker !== tracker ||
        this.supervisorWorkerId !== workerId
      )
        return;
      const pendingIds = new Set(pending.map((r) => r.id));
      for (const req of pending) {
        if (this.repliedSupervisorIds.has(req.id)) continue;
        if (!this.supervisorWaits.has(req.id)) {
          const waitId = `${tracker.runId}:supervisor:${req.id}`;
          this.supervisorWaits.set(req.id, waitId);
          this.openConsoleWait({
            id: waitId,
            kind: "supervisor",
            reason: "Worker needs a decision",
            startedAt: req.startedAt,
            terminalOnly: this.terminalOnly,
          });
        }
      }
      for (const [reqId, waitId] of [...this.supervisorWaits.entries()]) {
        if (!pendingIds.has(reqId)) {
          this.supervisorWaits.delete(reqId);
          this.closeConsoleWait(waitId);
        }
      }
    } catch {
      /* Read-only reconciliation is best-effort. */
    } finally {
      this.supervisorScanInFlight = false;
    }
  }
  private openConsoleWait(wait: RunWait): void {
    if (!this.waitTracker) return;
    this.consoleWaits.add(wait.id);
    this.waitTracker.open(wait);
  }
  private closeConsoleWait(id: string): void {
    if (!this.consoleWaits.delete(id)) return;
    if (this.questionWaitId === id) this.questionWaitId = undefined;
    this.waitTracker?.close(id);
  }
  private closeQuestionWait(): void {
    if (!this.questionWaitId) return;
    const id = this.questionWaitId;
    this.questionWaitId = undefined;
    this.closeConsoleWait(id);
  }
  private syncSupervisorWorker(): void {
    const activeWorkerId = this.deps.workers.active()?.id;
    if (activeWorkerId === this.supervisorWorkerId) return;
    this.scanEpoch++;
    for (const waitId of this.supervisorWaits.values())
      this.closeConsoleWait(waitId);
    this.supervisorWaits.clear();
    this.repliedSupervisorIds.clear();
    this.supervisorWorkerId = activeWorkerId;
    if (!activeWorkerId || !this.waitTracker) this.stopSupervisorPolling();
  }
  private startSupervisorPolling(): void {
    if (this.supervisorTimer || !this.waitTracker) return;
    this.supervisorTimer = setInterval(() => {
      void this.reconcileSupervisorRequests();
    }, this.supervisorPollMs);
    this.supervisorTimer.unref?.();
  }
  private stopSupervisorPolling(): void {
    if (!this.supervisorTimer) return;
    clearInterval(this.supervisorTimer);
    this.supervisorTimer = undefined;
  }
  startRefusal(): string | undefined {
    if (this.closing) return "The console is shutting down.";
    if (this.active) return "An Issue run is already active.";
    return undefined;
  }
  async startIssueRun(issue?: number): Promise<string> {
    const refusal = this.startRefusal();
    if (refusal) throw new Error(refusal);
    this.snapshot = undefined;
    this.ended = undefined;
    this.retroScope = undefined;
    this.retroHandled = false;
    if (issue !== undefined)
      this.deps.runStatus?.show({ issue, label: "preparing" });
    this.active = Promise.resolve()
      .then(() =>
        this.deps.startRun(issue, this, (snapshot) => {
          // Shutdown already cleared the status; a late snapshot shows nothing.
          if (this.closing) return;
          this.snapshot = snapshot;
          this.deps.runStatus?.show({
            issue: snapshot.issue,
            ...(snapshot.title === undefined ? {} : { title: snapshot.title }),
            label: progressLabel(snapshot),
          });
          if (
            snapshot.state === "planning" ||
            snapshot.state === "implementation"
          )
            this.reportNext(
              `The Issue run continues with ${snapshot.phase ?? snapshot.state}.`,
            );
        }),
      )
      .then(
        (outcome) => this.settle(issue, { outcome }),
        (error: unknown) =>
          this.settle(issue, {
            error: error instanceof Error ? error.message : String(error),
          }),
      )
      .finally(() => {
        this.active = undefined;
      });
    return issue === undefined
      ? "Started the next Issue run."
      : `Started Issue run #${issue}.`;
  }

  /** Keep the ended run on screen until shutdown; never rejects `active`. */
  private settle(issue: number | undefined, settled: RunEndInput["settled"]) {
    if (this.closing) return;
    let reply = summaryOf({
      ...(this.snapshot ? { snapshot: this.snapshot } : {}),
      settled,
    });
    try {
      const ended = describeRunEnd({
        ...(issue === undefined ? {} : { issue }),
        ...(this.snapshot ? { snapshot: this.snapshot } : {}),
        settled,
        offerRetro: !!this.deps.retro,
      });
      if (!ended) {
        if ("error" in settled) this.notify(settled.error);
        return;
      }

      this.ended = ended;
      this.deps.runStatus?.show(ended);
      try {
        this.deps.onRunEnd?.(ended);
      } catch {
        /* The hook must not break the end-of-run display. */
      }
      if (this.deps.announceRunEnd === false) {
        reply = ended.summary;
        if ("error" in settled) this.notify(settled.error);
        return;
      }
      reply = ended.message;
      this.deps.pi.sendMessage(
        { customType: "patchmill", content: ended.message, display: true },
        { triggerTurn: ended.explain || !!ended.retroEnd },
      );
    } catch {
      /* Display only. The Pi context may already be closed. */
    } finally {
      this.reportNext(reply);
    }
  }

  /** The Issue run end that a Retro can cover, when the ended run has one. */
  retroOffer() {
    return this.deps.retro && !this.active && !this.retroHandled
      ? this.ended?.retroEnd
      : undefined;
  }

  private async claimRetro() {
    const retro = this.deps.retro;
    const ended = this.ended;
    const end = this.retroOffer();
    const runDir = this.snapshot?.runDir;
    if (!retro || !ended || !end || !runDir)
      return { ok: false as const, text: "No Issue run end offers a Retro." };
    const claim = await claimConsoleRetro(retro, { runDir, end });
    // A held lock leaves the offer open, so the maintainer can try again.
    if (claim.ok || !claim.retry) this.retroHandled = true;
    return claim.ok ? { ...claim, retro, issue: ended.issue } : claim;
  }

  /** Claims the Retro and returns its instructions for the Console agent. */
  async startRetro(): Promise<string> {
    const claim = await this.claimRetro();
    if (!claim.ok) return claim.text;
    this.retroScope = claim.scope;
    try {
      return await retroInstructions({
        config: claim.retro.config,
        host: claim.retro.host,
        repoRoot: claim.retro.repoRoot,
        issue: claim.issue,
        issueDir: claim.issueDir,
        scope: claim.scope,
        interactive: true,
      });
    } catch (error) {
      this.retroScope = undefined;
      const reason = error instanceof Error ? error.message : String(error);
      await finishRetro(claim.scope, "failed", reason).catch(() => {});
      return `The Retro could not start: ${reason}`;
    }
  }

  /** Records a skipped Retro, so a later sweep does not run one either. */
  async skipRetro(): Promise<string> {
    const claim = await this.claimRetro();
    if (!claim.ok) return claim.text;
    await finishRetro(claim.scope, "skipped", "The maintainer skipped it.");
    return "The Retro is skipped.";
  }

  async finishRetro(summary: string): Promise<string> {
    const scope = this.retroScope;
    if (!scope) return "No Retro is running.";
    this.retroScope = undefined;
    await finishRetro(scope, "done", summary);
    return `The Retro is done. Findings: ${scope.findings}`;
  }

  runPlanning(launch: PhaseLaunch, feedback?: string): Promise<PhaseRun> {
    return this.planning.run(
      launch,
      feedback,
      this.closing ? aborted : undefined,
    );
  }

  async planningDialogFacts() {
    return this.planning.launch
      ? collectPlanningDialogFacts(this.planning.launch)
      : undefined;
  }

  /** The issue of the current Planning launch, or undefined outside one. */
  planningIssue(): number | undefined {
    return this.planning.launch?.planningReview?.issue.number;
  }

  planningGate() {
    return this.planning.gate;
  }

  async submitPlanning(
    result: AgentResult,
    approval?: PhaseRun["planningApproval"],
  ): Promise<string> {
    const reply = await this.planning.submit(result, approval);
    if (!this.planning.launch) this.closeQuestionWait();
    return reply;
  }

  async runImplementation(launch: PhaseLaunch): Promise<PhaseRun> {
    if (this.closing) return aborted;
    this.startSupervisorPolling();
    try {
      return await this.deps.workers.run(launch);
    } finally {
      this.syncSupervisorWorker();
      if (!this.deps.workers.active()) this.stopSupervisorPolling();
    }
  }

  async resumeImplementation(
    launch: PhaseLaunch,
    guidance: string,
  ): Promise<PhaseRun> {
    if (this.closing) return aborted;
    this.startSupervisorPolling();
    try {
      return await this.deps.workers.resume(launch, guidance);
    } finally {
      this.syncSupervisorWorker();
      if (!this.deps.workers.active()) this.stopSupervisorPolling();
    }
  }

  awaitContinue(wait: Wait): Promise<"continue" | "quit"> {
    if (this.closing) return Promise.resolve("quit");
    return new Promise((resolve) => {
      this.openWait({ kind: "continue", wait, resolve });
    });
  }

  private awaitStep(
    message: string,
    signal: AbortSignal,
  ): Promise<"continue" | "quit"> {
    if (this.closing || signal.aborted) return Promise.resolve("quit");
    return new Promise((resolve) => {
      const wait: PendingWait = {
        kind: "continue",
        wait: { kind: "step", message },
        resolve,
      };
      signal.addEventListener(
        "abort",
        () => {
          if (this.pending === wait) this.pending = undefined;
          resolve("quit");
        },
        { once: true },
      );
      this.openWait(wait);
    });
  }

  /** Saves the wait and posts its message; a failed post leaves no wait. */
  private openWait(pending: PendingWait): void {
    this.pending = pending;
    try {
      this.deps.pi.sendMessage(
        {
          customType: "patchmill",
          content: pending.wait.message,
          display: true,
        },
        { triggerTurn: true },
      );
    } catch (error) {
      if (this.pending === pending) this.pending = undefined;
      throw error;
    }
    this.reportNext(pending.wait.message);
  }

  async continueRun(): Promise<string> {
    const pending = this.pending;
    if (pending?.kind !== "continue")
      return pending?.kind === "guidance"
        ? "The Issue run waits for an answer to the worker's question, not for a merge. Discuss the question with the maintainer, then send the answer with `patchmill_confirm_block_guidance`."
        : "No Issue run is waiting for a merge.";
    this.pending = undefined;
    if (pending.wait.kind === "step") {
      // The next step can need this turn to end, so the tool cannot wait.
      pending.resolve("continue");
      return "The workflow step continues. Patchmill reports what comes next. End your turn.";
    }
    const next = new Promise<string>((resolveNext) => {
      this.next = resolveNext;
    });
    pending.resolve("continue");
    return next;
  }

  awaitGuidance(summary: string): Promise<BlockAnswer> {
    if (this.closing) return Promise.resolve({ kind: "quit" });
    return new Promise((resolve) => {
      const message = guidanceMessage(summary, this.snapshot?.issue);
      this.openWait({
        kind: "guidance",
        wait: { kind: "guidance", question: summary, message },
        resolve,
      });
    });
  }

  async confirmGuidance(text: string): Promise<string> {
    const pending = this.pending;
    if (pending?.kind !== "guidance") return "No worker is blocked.";
    this.pending = undefined;
    pending.resolve({ kind: "guidance", text });
    return "Guidance submitted. The worker resumes in this Issue run.";
  }

  async choosePullRequestReadiness(input: {
    issue: number;
    pullRequest: { number: number; url: string };
    draftFirst: boolean;
  }): Promise<"ready" | "draft"> {
    const select = this.deps.select;
    if (this.closing || !select) return "draft";
    const title = `Implementation of issue #${input.issue} is done and its checks pass. How should pull request #${input.pullRequest.number} go to review?`;
    const options = input.draftFirst
      ? [KEEP_DRAFT, MARK_READY]
      : [MARK_READY, KEEP_DRAFT];
    try {
      const choice = await this.withDialogWait("Mark PR ready?", () =>
        select(title, options, {
          signal: this.dialogs.signal,
        }),
      );
      return choice === MARK_READY && !this.closing ? "ready" : "draft";
    } catch {
      // A stale UI context or a dismissed dialog keeps the draft.
      return "draft";
    }
  }

  async awaitQuotaReset(input: {
    until: Date;
    signal: AbortSignal;
  }): Promise<"continue" | "stop" | "quit"> {
    const ended = AbortSignal.any([input.signal, this.dialogs.signal]);
    if (!ended.aborted) {
      const choice = await this.askDuringQuotaWait(input, ended);
      if (this.closing) return "quit";
      if (choice === TRY_NOW) return "continue";
      if (choice === STOP_RUN) return "stop";
      // Escape or a failed dialog does not end the wait.
      await untilAborted(ended);
    }
    return this.closing ? "quit" : "continue";
  }

  private async askDuringQuotaWait(
    { until, signal }: { until: Date; signal: AbortSignal },
    ended: AbortSignal,
  ): Promise<string | undefined> {
    const select = this.deps.select;
    if (!select) return undefined;
    const at = clockText(until);
    const title = `The model provider's usage limit is reached. The worker continues at ${at}.`;
    try {
      const choice = await this.withDialogWait(
        `Usage limit: continues at ${at}`,
        () => select(title, [TRY_NOW, STOP_RUN], { signal: ended }),
      );
      // Pi does not tell the browser about a dialog that a timer closes.
      if (choice === undefined && signal.aborted && !this.closing) {
        this.deps.workflow?.setStatus(QUESTION_CLOSED_STATUS, title);
        this.deps.workflow?.setStatus(QUESTION_CLOSED_STATUS, undefined);
      }
      return choice;
    } catch {
      // A stale UI context must not stop the run.
      return undefined;
    }
  }

  notify(text: string): void {
    this.deps.pi.sendMessage(
      { customType: "patchmill", content: text, display: true },
      { triggerTurn: false },
    );
  }
  status(): ConsoleStatus {
    const worker = this.deps.workers.active();
    return {
      ...(this.snapshot ? { snapshot: this.snapshot } : {}),
      ...(worker ? { worker } : {}),
      ...(this.pending ? { waiting: this.pending.wait } : {}),
      ...(this.snapshot?.usage
        ? { estimatedCost: costLine(this.snapshot.usage) }
        : {}),
      ...(this.ended ? { ended: this.ended } : {}),
    };
  }
  shutdown(): Promise<void> {
    this.shutdownPromise ??= this.close();
    return this.shutdownPromise;
  }
  private async close(): Promise<void> {
    this.deps.runStatus?.clear();
    this.closing = true;
    this.setWaitTracker(undefined);
    this.dialogs.abort();
    this.planning.close(aborted);
    const pending = this.pending;
    this.pending = undefined;
    if (pending?.kind === "continue") pending.resolve("quit");
    if (pending?.kind === "guidance") pending.resolve({ kind: "quit" });
    this.reportNext("The console is shutting down.");
    try {
      await this.deps.workers.stopActive();
    } finally {
      await this.active;
    }
  }
  private reportNext(message: string) {
    const resolve = this.next;
    this.next = undefined;
    resolve?.(message);
  }
}

function guidanceMessage(question: string, issue: number | undefined): string {
  const worker =
    issue === undefined
      ? "The implementation worker"
      : `The implementation worker for issue #${issue}`;
  return [
    `${worker} is blocked and needs an answer. The Issue run is still open. It waits for the answer.`,
    `Question from the worker:\n${question}`,
    "Next: discuss the question with the maintainer. Then send the agreed answer with `patchmill_confirm_block_guidance`. The worker then resumes in this run. Do not tell the maintainer to quit or to start a new run.",
  ].join("\n\n");
}
