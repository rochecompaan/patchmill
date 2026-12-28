import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  ModelRuntime,
  SessionManager,
  createAgentSessionRuntime,
  createAgentSessionServices,
  createAgentSessionFromServices,
} from "@earendil-works/pi-coding-agent";
// A dependency of the pinned pi-coding-agent; Patchmill adds none.
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { resolvePiSubagentsPackageRoot } from "../pi/pi-subagents-package.ts";
import { keepSessionInOwnDir } from "./console-session.ts";
import { createConsoleSessionHost } from "./session-host.ts";

const startIssue = () =>
  fauxToolCall("patchmill_start_issue_run", { issue: 10 });
const cases = [
  // Pi ends the turn after the tool: the model is not called again.
  { name: "single", toolCalls: [startIssue()], expectedCalls: 1 },
  // The other tool does not end the turn, so the start waits for the model.
  {
    name: "mixed",
    toolCalls: [startIssue(), fauxToolCall("patchmill_run_status", {})],
    expectedCalls: 2,
  },
];

// Real SDK loader, agent loop and session switch, with a fake model.
const child = process.env.PATCHMILL_START_TOOL_CHILD;
for (const { name, toolCalls, expectedCalls } of cases) {
  if (child && child !== name) continue;
  test(
    `an agent's start request switches sessions after the turn (${name})`,
    { timeout: 15000 },
    async (t) => {
      // Isolate upstream process-global timers and environment from the test runner.
      if (!child) {
        const env = { ...process.env, PATCHMILL_START_TOOL_CHILD: name };
        delete env.NODE_TEST_CONTEXT;
        const result = spawnSync(
          process.execPath,
          ["--test", "--test-force-exit", import.meta.filename],
          { env, encoding: "utf8", timeout: 12000 },
        );
        assert.equal(result.status, 0, result.stdout + result.stderr);
        return;
      }
      const root = await mkdtemp(join(tmpdir(), "patchmill-start-tool-"));
      t.after(() => rm(root, { recursive: true, force: true }));
      for (const variable of [
        "PI_SUBAGENT_CHILD",
        "PI_SUBAGENT_PARENT_SESSION",
        "PI_SESSION_FILE",
        "PI_SESSION_ID",
      ])
        delete process.env[variable];
      const faux = fauxProvider();
      const model = faux.getModel();
      const modelRuntime = await ModelRuntime.create({
        authPath: join(root, "auth.json"),
        modelsPath: null,
        refreshOnCreate: false,
      });
      modelRuntime.registerNativeProvider(faux.provider);
      await modelRuntime.setRuntimeApiKey(model.provider, "test");

      const agentDir = join(root, "agent");
      let finish!: () => void;
      const runFinished = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const errors: string[] = [];
      const started: number[] = [];
      const host = createConsoleSessionHost({
        repoRoot: root,
        runsDir: "runs",
        issue: 9,
        switchSession: (path) =>
          runtime.switchSession(path, { cwdOverride: root }),
        startRun: async (issue) => {
          started.push(issue!);
          if (issue === 10) await runFinished;
          return { status: "no-work" };
        },
      });
      const runtime = await createAgentSessionRuntime(
        async (target) => {
          const services = await createAgentSessionServices({
            cwd: root,
            agentDir,
            modelRuntime,
            resourceLoaderOptions: {
              additionalExtensionPaths: [resolvePiSubagentsPackageRoot()],
              extensionFactories: [
                { name: "patchmill", factory: host.factory },
              ],
            },
          });
          assert.deepEqual(services.resourceLoader.getExtensions().errors, []);
          const created = await createAgentSessionFromServices({
            services,
            sessionManager: keepSessionInOwnDir(target.sessionManager),
            model,
            ...(target.sessionStartEvent
              ? { sessionStartEvent: target.sessionStartEvent }
              : {}),
          });
          return { ...created, services, diagnostics: [] };
        },
        { cwd: root, agentDir, sessionManager: SessionManager.inMemory(root) },
      );
      const bind = (session: typeof runtime.session) =>
        session.bindExtensions({
          onError: (error) => errors.push(error.error),
        });
      await bind(runtime.session);
      runtime.setRebindSession(bind);

      faux.setResponses([
        fauxAssistantMessage(toolCalls, { stopReason: "toolUse" }),
        fauxAssistantMessage("Done."),
      ]);
      await runtime.session.prompt("Yes, start issue 10.");
      assert.equal(faux.state.callCount, expectedCalls);
      assert.deepEqual(started, [9, 10]);
      assert.equal(
        runtime.session.sessionManager.getSessionDir(),
        join(root, "runs/issue-10/console"),
      );

      finish();
      await host.shutdown();
      await runtime.dispose();
      assert.deepEqual(errors, []);
    },
  );
}
