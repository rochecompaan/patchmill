import { randomBytes } from "node:crypto";
import { readRegularFile } from "./read-regular-file.ts";
import fs from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";

/** What a Usage source needs from `patchmill run`. Only `patchmill run` supplies it. */
export type UsageHooks = {
  /** Records the usage of a source directory that ended. Never throws. */
  sourceEnded(dir: string): Promise<void>;
  /** Records unrecorded usage before the next Issue selection. Never throws. */
  beforeSelection(): Promise<void>;
};

const FILE = "source.json";

async function writeAtomic(path: string, value: unknown): Promise<void> {
  const temporary = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    await fs.writeFile(temporary, JSON.stringify(value, null, 2) + "\n");
    await fs.rename(temporary, path);
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

function warnSafely(warn: (text: string) => void, text: string): void {
  try {
    warn(text);
  } catch {
    /* A warning sink cannot change execution. */
  }
}

/**
 * Writes `source.json` for a triage, Issue ranking, or Retro directory: the
 * issue, the pid, and the host of its producer. Never throws.
 */
export async function writeSourceFile(
  dir: string,
  input: { issue?: number; warn: (text: string) => void },
): Promise<void> {
  try {
    await fs.mkdir(dir, { recursive: true });
    await writeAtomic(join(dir, FILE), {
      ...(input.issue !== undefined ? { issue: input.issue } : {}),
      pid: process.pid,
      host: hostname(),
    });
  } catch {
    warnSafely(input.warn, "Could not write the usage source file.");
  }
}

/** Adds `endedAt` to `source.json`. Never throws. */
export async function endSourceFile(
  dir: string,
  input: { now: () => Date; warn: (text: string) => void },
): Promise<void> {
  try {
    const path = join(dir, FILE);
    let current: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(
        (await readRegularFile(path)).toString("utf8"),
      ) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
        current = parsed as Record<string, unknown>;
    } catch {
      /* Write a new file with the end only. */
    }
    await writeAtomic(path, {
      ...current,
      endedAt: input.now().toISOString(),
    });
  } catch {
    warnSafely(input.warn, "Could not mark the usage source as ended.");
  }
}

/** Ends a source: `endedAt`, then the recorder hook. Never throws. */
export async function endUsageSource(
  dir: string,
  input: {
    usage?: UsageHooks;
    now: () => Date;
    warn: (text: string) => void;
  },
): Promise<void> {
  await endSourceFile(dir, input);
  try {
    await input.usage?.sourceEnded(dir);
  } catch {
    /* The recorder logs its own failures. */
  }
}
