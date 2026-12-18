import type { CliOutput } from "../../main.ts";
import { createServeAuth } from "../../../web/auth.ts";
import { createServeSource } from "./source.ts";
import { runCommand, type CommandRunner } from "../../../process/command.ts";
import { startServeServer, type Serving } from "../../../web/server.ts";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  CONFIG_FILE,
  loadConfigSync,
  type PatchmillConfig,
} from "../../../config/config.ts";
import { stateTrackingMode } from "../../../kernel/state-tracking-mode.ts";
import { CONTROL_PLANE_FLAGS, parseServeArgs } from "./args.ts";
import { startControlPlane } from "./control-plane.ts";
import { parsePublicOrigin } from "../../../web/request-policy.ts";
export type ServeMainOptions = {
  output?: CliOutput;
  env?: NodeJS.ProcessEnv;
  startServer?: typeof startServeServer;
  createSource?: typeof createServeSource;
  repoRoot?: string;
  runner?: CommandRunner;
  startControlPlane?: typeof startControlPlane;
};
const HELP = `Usage: patchmill serve [--sample] [--host HOST] [--port PORT] [--public-origin URL]
       patchmill serve [--host HOST] [--port PORT] [--public-origin URL] [--api-host HOST] [--api-port PORT] [--db PATH] [--poll-interval DURATION] [--max-assignments-per-runner N]
Serve the repository board and its Web sessions. Use --sample for view-only design fixtures without a repository. Defaults: 127.0.0.1:4280. Open the printed link. With PATCHMILL_SERVE_TOKEN, add ?token=<token> to it.
Behind a TLS reverse proxy, set --public-origin URL or PATCHMILL_SERVE_PUBLIC_ORIGIN to the proxy's origin, for example https://board.example. The board then also accepts that host and origin, and an https origin gives a Secure cookie.
With workflow.stateTracking "control-plane", serve also runs the control plane: its API (default 127.0.0.1:4281), its database (default ~/.local/state/patchmill/control-plane.db), an issue download every --poll-interval (default 3m), and at most --max-assignments-per-runner active assignments for each runner (default 3).`;
export async function main(
  args: string[] = process.argv.slice(2),
  options: ServeMainOptions = {},
): Promise<number> {
  const output = options.output ?? {
    stdout: console.log,
    stderr: console.error,
  };
  let serving: Serving | undefined;
  let controlPlane: { close(): Promise<void> } | undefined;
  let hasSessions = false;
  let stopping = false;
  // Kept until the Web sessions have stopped, so a second Ctrl-C does not
  // exit Node and leave workers running.
  const stop = () => {
    if (stopping) {
      if (hasSessions)
        output.stderr(
          "Still stopping the Web sessions. Patchmill exits when every Pi process has ended.",
        );
      return;
    }
    stopping = true;
    if (hasSessions)
      output.stderr("Stopping the Web sessions and their workers…");
    void serving?.close().catch(() => {});
  };
  try {
    const flags = parseServeArgs(args);
    if (flags === "help") {
      output.stdout(HELP);
      return 0;
    }
    const env = options.env ?? process.env;
    const publicOrigin =
      flags.publicOrigin ??
      (env.PATCHMILL_SERVE_PUBLIC_ORIGIN
        ? parsePublicOrigin(
            env.PATCHMILL_SERVE_PUBLIC_ORIGIN,
            "PATCHMILL_SERVE_PUBLIC_ORIGIN",
          )
        : undefined);
    const repoRoot = options.repoRoot ?? process.cwd();
    const runner = options.runner ?? runCommand;
    // --sample works without a repository, so it reads only an existing config.
    const config: PatchmillConfig | undefined =
      !flags.sample || existsSync(join(repoRoot, CONFIG_FILE))
        ? loadConfigSync(repoRoot)
        : undefined;
    const mode = config ? stateTrackingMode(config).serve : "file";
    if (mode === "file" && CONTROL_PLANE_FLAGS.some((f) => args.includes(f))) {
      output.stderr(
        'Use --api-host, --api-port, --db, --poll-interval, and --max-assignments-per-runner only with workflow.stateTracking "control-plane".',
      );
      return 1;
    }
    if (mode === "control-plane" && flags.sample) {
      output.stderr("--sample does not work in control-plane mode.");
      return 1;
    }
    const auth = createServeAuth(env.PATCHMILL_SERVE_TOKEN, {
      secureCookie: publicOrigin?.scheme === "https",
    });
    let data: Awaited<ReturnType<typeof createServeSource>>;
    let apiUrl: string | undefined;
    if (mode === "control-plane" && config) {
      const started = await (options.startControlPlane ?? startControlPlane)({
        config,
        repoRoot,
        runner,
        env,
        flags,
        output,
      });
      controlPlane = started;
      apiUrl = started.apiUrl;
      data = { source: started.source, presence: started.presence };
    } else
      data = await (options.createSource ?? createServeSource)({
        sample: flags.sample,
        repoRoot,
        runner,
        ...(config ? { config } : {}),
        warn: (message) => output.stderr(`Warning: ${message}`),
      });
    serving = await (options.startServer ?? startServeServer)({
      host: flags.host,
      port: flags.port,
      auth,
      source: data.source,
      ...(data.sessions ? { sessions: data.sessions } : {}),
      ...(data.presence ? { presence: data.presence } : {}),
      ...(data.waitFeed ? { waitFeed: data.waitFeed } : {}),
      ...(publicOrigin ? { publicOrigin } : {}),
    });
    hasSessions = !!data.sessions;
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    if (serving.networkExposed)
      output.stderr(
        "Warning: the server is available on the network. HTTP does not encrypt content. Use only a trusted network or VPN.",
      );
    if (apiUrl) output.stdout(`Patchmill control-plane API: ${apiUrl}`);
    const label = `Patchmill ${flags.sample ? "sample data" : "board"}:`;
    const boardOrigin = publicOrigin?.origin ?? serving.origin;
    // A configured token is known to the operator, and logs must not keep it.
    if (auth.configured) {
      output.stdout(`${label} ${boardOrigin}/`);
      output.stdout(
        `Use the token from PATCHMILL_SERVE_TOKEN to log in: ${boardOrigin}/?token=<token>`,
      );
    } else
      output.stdout(
        `${label} ${boardOrigin}/?token=${encodeURIComponent(auth.token)}`,
      );
    await serving.closed;
    return 0;
  } catch (error) {
    output.stderr(
      error instanceof Error ? error.message : "Could not start the server.",
    );
    return 1;
  } finally {
    try {
      try {
        await serving?.close();
      } finally {
        // The web server closes first; it reads the store.
        await controlPlane?.close();
      }
    } finally {
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
    }
  }
}
