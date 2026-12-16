import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { object } from "../kernel/pi-usage-records.ts";
import {
  currentInventory,
  sameInventory,
  type FileStamp,
} from "./inventory.ts";
import { MARKER, readJsonFile, type UsageSource } from "./source.ts";

/** The record of one source's last recording, in `usage-recorded.json`. */
export type UsageMarker = {
  ledgerId: string;
  status: "recorded" | "faulted";
  facts: number;
  /** `<entry> <why>` of each skipped entry. */
  skipped: string[];
  stopped: boolean;
  writtenAt: string;
  inventory: FileStamp[];
};

const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

function isStamp(value: unknown): value is FileStamp {
  const stamp = object(value);
  if (typeof stamp?.path !== "string") return false;
  return (
    stamp.missing === true ||
    (typeof stamp.size === "number" && typeof stamp.mtimeMs === "number")
  );
}

export async function readMarker(
  dir: string,
): Promise<UsageMarker | undefined> {
  const value = object(await readJsonFile(join(dir, MARKER)));
  if (
    !value ||
    typeof value.ledgerId !== "string" ||
    (value.status !== "recorded" && value.status !== "faulted") ||
    typeof value.facts !== "number" ||
    !Array.isArray(value.skipped) ||
    !value.skipped.every((entry) => typeof entry === "string") ||
    typeof value.stopped !== "boolean" ||
    typeof value.writtenAt !== "string" ||
    !Array.isArray(value.inventory) ||
    !value.inventory.every(isStamp)
  )
    return undefined;
  return value as UsageMarker;
}

/** Writes the marker with a temporary file and `rename`. */
export async function writeMarker(
  dir: string,
  marker: UsageMarker,
): Promise<void> {
  const path = join(dir, MARKER);
  const temporary = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    await fs.writeFile(temporary, JSON.stringify(marker, null, 2) + "\n");
    await fs.rename(temporary, path);
  } catch (error) {
    await fs.rm(temporary, { force: true });
    throw error;
  }
}

/** Whether a source must be read again for this ledger. */
export async function markerIsCurrent(
  source: UsageSource,
  marker: UsageMarker | undefined,
  ledgerId: string,
): Promise<boolean> {
  if (!marker || marker.ledgerId !== ledgerId || marker.status !== "recorded")
    return false;
  const current = await currentInventory(source, marker.inventory);
  return current !== undefined && sameInventory(marker.inventory, current);
}

/**
 * The retention check: true only when the usage of the source directory is in
 * this ledger, nothing was skipped, its inputs did not change, and its producer
 * stopped or the marker is at least 7 days old. A retention policy must keep
 * every directory for which this is false.
 */
export async function isUsageRecorded(
  dir: string,
  ledgerId: string,
  now: Date = new Date(),
): Promise<boolean> {
  const absolute = resolve(dir);
  const marker = await readMarker(absolute);
  if (!marker || marker.skipped.length > 0) return false;
  const source: UsageSource = {
    kind: basename(dirname(absolute)) === "retros" ? "retro" : "run-attempt",
    dir: absolute,
    key: basename(absolute),
  };
  if (!(await markerIsCurrent(source, marker, ledgerId))) return false;
  const age = now.getTime() - Date.parse(marker.writtenAt);
  return marker.stopped || age >= RETENTION_MS;
}
