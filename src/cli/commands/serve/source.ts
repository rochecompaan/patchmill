import { loadConfig } from "../../../config/config.ts";
import { createHost } from "../../../host/factory.ts";
import { createKernelGit } from "../../../kernel/git.ts";
import type { CommandRunner } from "../../../process/command.ts";
import type { PatchmillConfig } from "../../../config/config.ts";
import type { Host, RepositorySetupHost } from "../../../host/types.ts";
import {
  createEligibleIssueResolver,
  createFileBoardState,
  createFileRunDataSource,
  type BoardRepository,
} from "../../../web/file-run-data.ts";
import { createSampleRunDataSource } from "../../../web/sample-data.ts";
import type { RunDataSource } from "../../../web/run-data.ts";
import { join } from "node:path";
import { probeIssueLock } from "../../../kernel/lock.ts";
import { consoleLockHeld } from "../../../console/console-lock.ts";
import { createSessionHub } from "../../../web/session/hub.ts";
import type { SessionHub } from "../../../web/session/types.ts";
import { createPresence, type Presence } from "../../../web/presence.ts";
import {
  createStaticWaitFeed,
  createWaitFeed,
  readActiveWaits,
  type WaitFeed,
} from "../../../web/wait-feed.ts";
import { createSessionLauncher } from "./session-launcher.ts";

/** The repository names, URLs, and base branch the board shows. */
export async function readBoardRepository(input: {
  config: PatchmillConfig;
  host: Pick<Host, "repository" | "pushRepository"> &
    Pick<RepositorySetupHost, "getRepository">;
  runner: CommandRunner;
  repoRoot: string;
}): Promise<BoardRepository> {
  const { config, host } = input;
  const repository = await host.repository();
  const slug = `${repository.owner}/${repository.repo}`;
  const target = await host.getRepository({ ...repository, slug });
  if (!target) throw Error("Could not resolve the repository URL.");
  const pushSlug = await host.pushRepository();
  const [owner, repo] = pushSlug.split("/") as [string, string];
  const pushed =
    slug.toLowerCase() === pushSlug.toLowerCase()
      ? target
      : await host.getRepository({ owner, repo, slug: pushSlug });
  if (!pushed) throw Error("Could not resolve the push repository URL.");
  const baseBranch =
    config.git.baseBranch ??
    (await createKernelGit(
      input.runner,
      input.repoRoot,
    ).remoteDefaultBranch()) ??
    repository.defaultBranch;
  return {
    repository: { name: slug, url: target.publicUrl },
    baseBranch,
    pushRepository: { slug: pushSlug, url: pushed.publicUrl },
  };
}

export async function createServeSource(input: {
  sample: boolean;
  repoRoot: string;
  /** The loaded config; read from the repository when absent. */
  config?: PatchmillConfig;
  runner: CommandRunner;
  warn: (message: string) => void;
}): Promise<{
  source: RunDataSource;
  sessions?: SessionHub;
  presence?: Presence;
  waitFeed?: WaitFeed;
}> {
  // Sample data stays view only: it has no Session hub and no presence.
  if (input.sample) {
    const source = createSampleRunDataSource();
    const snap = await source.snapshot();
    const sampleWaits = snap.issues
      .filter((i) => i.waits.length > 0)
      .map((i) => ({
        issue: i.number,
        title: i.title,
        since: i.waits[0]!.startedAt,
        wait: i.waits[i.waits.length - 1]!,
        waits: i.waits,
      }));
    return { source, waitFeed: createStaticWaitFeed(sampleWaits) };
  }
  const config = input.config ?? (await loadConfig(input.repoRoot));
  const host = createHost(config, input.runner, input.repoRoot);
  const metadata = await readBoardRepository({ ...input, config, host });
  const { repoRoot, runner, warn } = input;
  const now = () => new Date();
  const board = createFileBoardState({
    repoRoot,
    config,
    host,
    metadata,
    now,
    warn,
  });
  const presence = createServePresence();
  const sessions = createSessionHub({
    launch: createSessionLauncher({ config, repoRoot, runner }),
    lockHeld: async (issue) =>
      (await probeIssueLock(
        join(repoRoot, config.paths.runsDir, `issue-${issue}`, "lock"),
      )) || (await consoleLockHeld(repoRoot, config.paths.runsDir, issue)),
    warn,
  });
  const source = createFileRunDataSource({
    ...input,
    config,
    sessions,
    host,
    now,
    metadata,
    board,
  });
  const resolver = createEligibleIssueResolver({
    repoRoot,
    config,
    metadata,
    board,
    warn,
  });
  const waitFeed = createWaitFeed({
    readActiveWaits: () =>
      readActiveWaits({
        repoRoot,
        config,
        readEligibleIssues: resolver.readEligibleIssues,
        warn,
      }),
    presence,
    clock: {
      now: () => Date.now(),
      every(ms, fn) {
        const timer = setInterval(fn, ms);
        timer.unref();
        return () => clearInterval(timer);
      },
      after(ms, fn) {
        const timer = setTimeout(fn, ms);
        timer.unref();
        return () => clearTimeout(timer);
      },
    },
    warn,
  });
  return { source, sessions, presence, waitFeed };
}

export function createServePresence(): Presence {
  return createPresence({
    clock: {
      after(ms, fn) {
        const timer = setTimeout(fn, ms);
        timer.unref();
        return () => clearTimeout(timer);
      },
    },
  });
}
