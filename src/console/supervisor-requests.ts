import fs from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { resolvePiSubagentsPackageRoot } from "../pi/pi-subagents-package.ts";

export type PendingSupervisorRequest = {
  readonly id: string;
  readonly startedAt: string;
};

export type SupervisorRequestReader = (
  workerRunId: string,
) => Promise<readonly PendingSupervisorRequest[]>;

type ResolveChannelDir = (
  runId: string,
  agent: string,
  childIndex: number,
) => string;

let cachedResolver: Promise<ResolveChannelDir> | undefined;

async function loadResolveSupervisorChannelDir(): Promise<ResolveChannelDir> {
  if (!cachedResolver) {
    cachedResolver = (async () => {
      const root = resolvePiSubagentsPackageRoot();
      const modUrl = pathToFileURL(
        join(root, "src", "intercom", "native-supervisor-channel.js"),
      ).href;
      const mod = (await import(modUrl)) as {
        resolveSupervisorChannelDir?: ResolveChannelDir;
      };
      if (typeof mod.resolveSupervisorChannelDir !== "function") {
        throw new Error(
          "pi-subagents native-supervisor-channel does not export resolveSupervisorChannelDir",
        );
      }
      return mod.resolveSupervisorChannelDir;
    })();
  }
  return cachedResolver;
}

function safeSegment(value: string): string {
  return (
    value
      .trim()
      .replace(/[^A-Za-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "unknown"
  );
}

/**
 * Read-only adapter that inspects pending supervisor request files for an
 * active pi-subagents worker runId using the package's channel layout.
 */
export function createSupervisorRequestReader(options?: {
  channelRoot?: string;
  now?: () => number;
  resolveChannelDir?: ResolveChannelDir;
}): SupervisorRequestReader {
  const now = options?.now ?? Date.now;
  return async (workerRunId: string) => {
    if (!workerRunId) return [];
    const resolveChannelDir =
      options?.resolveChannelDir ?? (await loadResolveSupervisorChannelDir());
    const channelRoot =
      options?.channelRoot ?? dirname(resolveChannelDir("probe", "agent", 0));
    let entries;
    try {
      entries = await fs.readdir(channelRoot, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const prefix = `${safeSegment(workerRunId)}-`;
    const nowMs = now();
    const pending: PendingSupervisorRequest[] = [];
    const seen = new Set<string>();
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.startsWith(prefix)) continue;
      const channelDir = join(channelRoot, entry.name);
      const requestsDir = join(channelDir, "requests");
      const repliesDir = join(channelDir, "replies");
      let files: string[];
      try {
        files = await fs.readdir(requestsDir);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }
      for (const file of files) {
        if (!file.endsWith(".json")) continue;
        let parsed: Record<string, unknown>;
        try {
          const raw = await fs.readFile(join(requestsDir, file), "utf8");
          const value: unknown = JSON.parse(raw);
          if (typeof value !== "object" || value === null) continue;
          parsed = value as Record<string, unknown>;
        } catch {
          continue;
        }
        if (
          parsed.type !== "subagent.supervisor.request" ||
          typeof parsed.id !== "string" ||
          parsed.id.length === 0 ||
          parsed.expectsReply === false ||
          parsed.runId !== workerRunId
        )
          continue;
        if (
          typeof parsed.agent === "string" &&
          typeof parsed.childIndex === "number"
        ) {
          const expectedName = basename(
            resolveChannelDir(parsed.runId, parsed.agent, parsed.childIndex),
          );
          if (expectedName !== entry.name) continue;
        }
        if (typeof parsed.expiresAt === "number" && parsed.expiresAt <= nowMs)
          continue;
        const replyFile = join(repliesDir, file);
        try {
          await fs.access(replyFile);
          continue;
        } catch {
          // No reply file yet; still pending.
        }
        if (seen.has(parsed.id)) continue;
        seen.add(parsed.id);
        const createdAt =
          typeof parsed.createdAt === "number" &&
          Number.isFinite(parsed.createdAt)
            ? new Date(parsed.createdAt).toISOString()
            : new Date(nowMs).toISOString();
        pending.push({ id: parsed.id, startedAt: createdAt });
      }
    }
    return pending;
  };
}
