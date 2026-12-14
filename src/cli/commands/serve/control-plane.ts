import { join } from "node:path";
import type { PatchmillConfig } from "../../../config/config.ts";
import { startControlPlaneApi } from "../../../control-plane/api-server.ts";
import {
  createIssueDownload,
  startPolling,
  SYSTEM_POLL_CLOCK,
  type PollClock,
} from "../../../control-plane/issue-download.ts";
import { createControlPlaneLog } from "../../../control-plane/log.ts";
import { readRepositoryKey } from "../../../control-plane/repository-key.ts";
import { DEFAULT_MAX_ASSIGNMENTS_PER_RUNNER } from "../../../control-plane/protocol.ts";
import { ControlPlaneStore } from "../../../control-plane/store.ts";
import {
  DEFAULT_STATE_DIR,
  resolveControlPlaneToken,
} from "../../../control-plane/token.ts";
import { createHost } from "../../../host/factory.ts";
import type { Host, RepositorySetupHost } from "../../../host/types.ts";
import type { CommandRunner } from "../../../process/command.ts";
import { createControlPlaneBoardState } from "../../../web/control-plane-board.ts";
import { createFileRunDataSource } from "../../../web/file-run-data.ts";
import type { Presence } from "../../../web/presence.ts";
import type { RunDataSource } from "../../../web/run-data.ts";
import type { CliOutput } from "../../main.ts";
import type { ServeFlags } from "./args.ts";
import { createServePresence, readBoardRepository } from "./source.ts";

export const DEFAULT_API_HOST = "127.0.0.1";
export const DEFAULT_API_PORT = 4281;
export const DEFAULT_POLL_INTERVAL_MS = 180_000;
export const DEFAULT_DB_PATH = (env: NodeJS.ProcessEnv) =>
  join(DEFAULT_STATE_DIR(env), "control-plane.db");

/**
 * Starts the control plane for `patchmill serve`: the store, the API
 * listener, polling, and the board data. Refuses to start when the
 * repository, the database, or the API address cannot be used.
 */
export async function startControlPlane(input: {
  config: PatchmillConfig;
  repoRoot: string;
  runner: CommandRunner;
  env: NodeJS.ProcessEnv;
  flags: ServeFlags;
  output: CliOutput;
  host?: Host & Pick<RepositorySetupHost, "getRepository">;
  now?: () => Date;
  clock?: PollClock;
}): Promise<{
  apiUrl: string;
  apiExposed: boolean;
  source: RunDataSource;
  presence: Presence;
  close(): Promise<void>;
}> {
  const { config, repoRoot, runner, env, flags, output } = input;
  const now = input.now ?? (() => new Date());
  const host = input.host ?? createHost(config, runner, repoRoot);
  const log = createControlPlaneLog(
    (line) => output.stderr(line.trimEnd()),
    now,
  );
  const [metadata, repository, token] = await Promise.all([
    readBoardRepository({ config, host, runner, repoRoot }),
    readRepositoryKey({ config, host, runner, repoRoot }),
    resolveControlPlaneToken({ env, create: true }),
  ]);
  const path = flags.db ?? DEFAULT_DB_PATH(env);
  const store = ControlPlaneStore.open({
    path,
    repository,
    now,
    ...(flags.maxAssignmentsPerRunner !== undefined
      ? { maxAssignmentsPerRunner: flags.maxAssignmentsPerRunner }
      : {}),
  });
  try {
    // Issues may have changed while serve was stopped.
    store.setTriageDue();
    const download = createIssueDownload({ host, store, now, log });
    const api = await startControlPlaneApi({
      host: flags.apiHost ?? DEFAULT_API_HOST,
      port: flags.apiPort ?? DEFAULT_API_PORT,
      token,
      store,
      download,
      log,
    });
    log({
      level: "info",
      op: "start",
      schemaVersion: store.schemaVersion,
      database: path,
      repository,
      api: api.url,
      maxAssignmentsPerRunner:
        flags.maxAssignmentsPerRunner ?? DEFAULT_MAX_ASSIGNMENTS_PER_RUNNER,
    });
    if (api.networkExposed)
      output.stderr(
        "Warning: the control-plane API is available on the network. HTTP does not encrypt content. Use only a trusted network or VPN.",
      );
    const source = createFileRunDataSource({
      repoRoot,
      config,
      host,
      metadata,
      runner,
      now,
      warn: (message) => output.stderr(`Warning: ${message}`),
      board: createControlPlaneBoardState({ store }),
    });
    const polling = startPolling({
      download,
      intervalMs: flags.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS,
      clock: input.clock ?? SYSTEM_POLL_CLOCK,
      log,
    });
    let closing: Promise<void> | undefined;
    return {
      apiUrl: api.url,
      apiExposed: api.networkExposed,
      source,
      presence: createServePresence(),
      close: () =>
        (closing ??= (async () => {
          try {
            await polling.stop();
            await api.close();
          } finally {
            store.close();
          }
        })()),
    };
  } catch (error) {
    store.close();
    throw error;
  }
}
