import type {
  ExtensionFactory,
  ExtensionCommandContext,
} from "@earendil-works/pi-coding-agent";
import { ConsoleController, type StartRun } from "./controller.ts";
import type { SupervisorRequestReader } from "./supervisor-requests.ts";
import type { EndedRun } from "./run-end.ts";
import type { ConsoleRetro } from "./retro-offer.ts";
import { SubagentsClient, type EventBus } from "./subagents-client.ts";
import { createWorkerLauncher } from "./worker-launcher.ts";
import { stopWorkers } from "./stray-workers.ts";
import { registerConsoleTools } from "./tools.ts";
import { registerStartIssueTool } from "./start-issue-tool.ts";
import { registerStepCommands } from "./step-commands.ts";
import { followParentTurn } from "./workflow-participant.ts";
import { createRunStatus, type RunStatus } from "./run-status.ts";

export function createPatchmillExtension(options: {
  firstIssue?: number;
  switchIssue?: (issue: number, ctx: ExtensionCommandContext) => Promise<void>;
  startRun: StartRun;
  client?: (events: EventBus) => SubagentsClient;
  registerShutdown?: (shutdown: () => Promise<void>) => void;
  /** Post the end-of-run message; the Web session posts its own. */
  announceRunEnd?: boolean;
  /** Called with each described Issue run end. */
  onRunEnd?: (ended: EndedRun) => void;
  /** Without it, the console offers no Retro. */
  retro?: ConsoleRetro;
  /** Whether chat replies and dialogs require the terminal console. Default true. */
  terminalOnlyConsole?: boolean;
  /** Optional read-only supervisor request scanner override. */
  listPendingSupervisorRequests?: SupervisorRequestReader;
  /** Optional supervisor reconciliation interval override. */
  supervisorPollMs?: number;
}): ExtensionFactory {
  return (pi) => {
    let controller: ConsoleController | undefined;
    let client: SubagentsClient | undefined;
    let runStatus: RunStatus | undefined;
    let abortTurn: (() => void) | undefined;
    const turn = followParentTurn(() => abortTurn?.());
    const onResize = () => runStatus?.refresh();
    let startBlocked: string | undefined =
      "Stray-worker cleanup is pending. Patchmill will not start the Issue run.";
    const getController = () => {
      if (!controller) throw new Error("Patchmill console has not started.");
      return controller;
    };
    const startIssueRun = async (issue?: number) =>
      startBlocked ?? getController().startIssueRun(issue);
    const startRefusal = () => getController().startRefusal() ?? startBlocked;
    registerConsoleTools(pi, getController);
    registerStepCommands(pi, () => controller?.workflow);
    if (options.switchIssue) registerStartIssueTool(pi, startRefusal);
    pi.registerCommand("patchmill-issue", {
      description: "Switch to an issue's console session and start its run.",
      async handler(args, ctx) {
        const issue = Number(args.trim());
        if (!/^[1-9]\d*$/.test(args.trim()) || !Number.isSafeInteger(issue)) {
          pi.sendMessage({
            customType: "patchmill",
            content:
              "Use /patchmill-issue N with a positive integer issue number.",
            display: true,
          });
          return;
        }
        const refusal = startRefusal();
        if (refusal) {
          getController().notify(refusal);
          return;
        }
        await options.switchIssue?.(issue, ctx);
      },
    });
    pi.on("session_start", async (_event, ctx) => {
      if (controller) return;
      abortTurn = () => ctx.abort();
      if (ctx.hasUI) {
        runStatus = createRunStatus({
          setStatus: (key, text) => ctx.ui.setStatus(key, text),
          columns: () => process.stdout.columns || 80,
        });
        process.stdout.on("resize", onResize);
      }
      client = options.client?.(pi.events) ?? new SubagentsClient(pi.events);
      controller = new ConsoleController({
        pi,
        session: ctx.sessionManager,
        workers: createWorkerLauncher(client),
        startRun: options.startRun,
        workflow: {
          pi,
          turn,
          setStatus: (key, text) => ctx.ui.setStatus(key, text),
        },
        ...(runStatus ? { runStatus } : {}),
        ...(ctx.hasUI
          ? {
              select: (
                title: string,
                choices: string[],
                opts?: { signal?: AbortSignal },
              ) => ctx.ui.select(title, choices, opts),
            }
          : {}),
        ...(options.announceRunEnd === undefined
          ? {}
          : { announceRunEnd: options.announceRunEnd }),
        ...(options.onRunEnd ? { onRunEnd: options.onRunEnd } : {}),
        ...(options.retro ? { retro: options.retro } : {}),
        terminalOnly: options.terminalOnlyConsole ?? true,
        ...(options.listPendingSupervisorRequests
          ? {
              listPendingSupervisorRequests:
                options.listPendingSupervisorRequests,
            }
          : {}),
        ...(options.supervisorPollMs === undefined
          ? {}
          : { supervisorPollMs: options.supervisorPollMs }),
      });
      try {
        const stopped = await stopWorkers(client);
        startBlocked = stopped.ok
          ? undefined
          : `Worker ${stopped.stuck.join(", ")} did not stop. Patchmill will not start the Issue run.`;
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        startBlocked = `Stray-worker cleanup failed: ${reason}. Patchmill will not start the Issue run.`;
      }
      if (startBlocked) {
        controller.notify(startBlocked);
        return;
      }
      if (options.firstIssue !== undefined)
        await startIssueRun(options.firstIssue);
    });
    pi.on("before_agent_start", () => {
      controller?.onAgentStart();
    });
    pi.on("agent_start", () => {
      turn.started();
      controller?.onAgentStart();
    });
    pi.on("agent_end", (event) => {
      controller?.onAgentEnd(
        event.messages as readonly { role?: unknown; stopReason?: unknown }[],
      );
    });
    pi.on("agent_settled", (event) => {
      turn.ended();
      controller?.onAgentSettled(event);
    });
    pi.on("message_start", (event) => {
      const msg = event.message as {
        role?: unknown;
        customType?: unknown;
        details?: Record<string, unknown>;
      };
      if (
        msg?.role === "custom" &&
        msg.customType === "subagent_supervisor_request"
      ) {
        controller?.onSupervisorRequest(msg.details);
      }
    });
    pi.on("tool_result", (event) => {
      controller?.onSupervisorToolResult({
        toolName: event.toolName,
        isError: event.isError,
        details: event.details as Record<string, unknown> | undefined,
        input: event.input as Record<string, unknown> | undefined,
      });
    });
    let shutdownPromise: Promise<void> | undefined;
    const shutdown = () =>
      (shutdownPromise ??= (async () => {
        try {
          await controller?.shutdown();
        } finally {
          process.stdout.off("resize", onResize);
          runStatus?.clear();
          client?.dispose();
        }
      })());
    options.registerShutdown?.(shutdown);
    pi.on("session_shutdown", shutdown);
  };
}
