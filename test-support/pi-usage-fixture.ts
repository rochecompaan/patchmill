import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";

const FIXTURES = join(
  dirname(fileURLToPath(import.meta.url)),
  "fixtures",
  "pi-usage",
);

export const ATTEMPT_A = "issue-7/20261201-100000-aaaa";
export const ATTEMPT_B = "issue-7/20261202-100000-bbbb";
export const NO_REPLY = "issue-7/20261204-100000-ffff";
export const LOST_PROJECTION = "issue-7/20261205-100000-0001";
export const TRIAGE = "triage/20261201-090000-cccc";
export const SELECTION = "selection/20261201-080000-dddd";
export const RETRO = "issue-7/retros/20261203-100000-eeee";
/** The async run IDs of attempt A: completion form, file form, and neither. */
export const R1 = "ad9c8f17-5460-4086-9247-2f52d7290670";
export const R2 = "17fd2d8e-6d1f-47d2-bbba-f2522df03ac7";
export const R3 = "c5c6ac79-932f-47f1-bd05-04768f0cc27d";
/** The async run ID of attempt B's planning launch, recovered from the Console. */
export const R4 = "e489effc-e724-47d3-8b61-f18af6d5bfed";

/** A temporary copy of the Pi usage fixtures. */
export async function usageFixture(
  t: TestContext,
): Promise<{ root: string; runs: string }> {
  const root = await fs.mkdtemp(join(tmpdir(), "patchmill-usage-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.cp(FIXTURES, root, { recursive: true });
  return { root, runs: join(root, "runs") };
}

/** Reads a JSONL file as rows. */
export async function readRows(path: string): Promise<unknown[]> {
  return (await fs.readFile(path, "utf8"))
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as unknown);
}

export async function writeRows(path: string, rows: unknown[]): Promise<void> {
  await fs.writeFile(
    path,
    rows.map((row) => JSON.stringify(row)).join("\n") + "\n",
  );
}
