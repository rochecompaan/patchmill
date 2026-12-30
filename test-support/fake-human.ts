import { once } from "node:events";
import { resolve } from "node:path";
import type {
  HumanChannel,
  Wait,
  BlockAnswer,
} from "../src/kernel/human-channel.ts";
import { rpcModeLauncher } from "../src/kernel/launch.ts";
import {
  commandLimits,
  commandLimitsEnv,
} from "../src/pi/command-timeout-extension.ts";
import type { Scenario } from "./run-once-fixture.ts";

export function fakeHuman(
  c: Scenario,
  script: {
    onWait?: (wait: Wait, count: number) => Promise<"continue" | "quit">;
    onGuidance?: (summary: string) => Promise<BlockAnswer>;
    quitPlanningAt?: number;
    onReadiness?: () => Promise<"ready" | "draft">;
    onQuotaWait?: (
      input: Parameters<HumanChannel["awaitQuotaReset"]>[0],
    ) => ReturnType<HumanChannel["awaitQuotaReset"]>;
  } = {},
): HumanChannel & { calls: string[]; feedback: string[] } {
  const calls: string[] = [];
  const feedback: string[] = [];
  let planningCount = 0;
  let waitCount = 0;
  const launch = rpcModeLauncher({
    command: c.deps.piCommand,
    agentDir: resolve(c.repoRoot, c.config.pi.agentDir),
    extensionPaths: c.deps.extensionPaths,
    env: commandLimitsEnv(commandLimits(c.config.pi)),
  });
  return {
    calls,
    feedback,
    async runPlanning(request, reason) {
      calls.push("planning");
      if (reason !== undefined) feedback.push(reason);
      if (++planningCount === script.quitPlanningAt)
        return {
          session: { exitCode: null, timedOut: false, aborted: true },
          result: { ok: false, reason: "Planning quit" },
        };
      return launch(request);
    },
    runImplementation(request) {
      calls.push("implementation");
      return launch(request);
    },
    resumeImplementation(request, guidance) {
      calls.push(`resume:${guidance}`);
      return launch(request);
    },
    async awaitContinue(wait) {
      calls.push(`wait:${wait.kind}`);
      return script.onWait?.(wait, ++waitCount) ?? "quit";
    },
    async awaitGuidance(summary) {
      calls.push("guidance");
      return script.onGuidance?.(summary) ?? { kind: "quit" };
    },
    async choosePullRequestReadiness(input) {
      calls.push(`readiness:${input.pullRequest.number}:${input.draftFirst}`);
      return script.onReadiness?.() ?? "draft";
    },
    async awaitQuotaReset(input) {
      calls.push("quota-wait");
      if (script.onQuotaWait) return script.onQuotaWait(input);
      if (!input.signal.aborted) await once(input.signal, "abort");
      return "continue";
    },
    notify(text) {
      calls.push(`notify:${text}`);
    },
  };
}
