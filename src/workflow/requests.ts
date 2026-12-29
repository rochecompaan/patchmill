import fs from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { errorMessage } from "../kernel/errors.ts";
import { isRecord } from "../ledger/catalog.ts";
import type { EndStep, SetStep, StepAnswer } from "./engine.ts";

export type StepRequest = { runId: string } & (
  | ({ kind: "end" } & EndStep)
  | ({ kind: "set" } & SetStep)
);

const POLL_MS = 1000;
const TAKE_MS = 30_000;
const PENDING = /^([0-9a-f-]{36})\.json$/;
const TAKEN = /^([0-9a-f-]{36})\.taken\.json$/;

/** Where the engine of the workflow folder `dir` takes requests. */
export const requestsFolder = (dir: string) => join(dir, "requests");

type Suffix = "" | ".taken" | ".answer" | ".withdrawn";
const file = (dir: string, id: string, suffix: Suffix = "") =>
  join(dir, `${id}${suffix}.json`);

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

/** False when another process renamed the file first. */
async function rename(from: string, to: string): Promise<boolean> {
  try {
    await fs.rename(from, to);
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

async function readText(path: string): Promise<string | undefined> {
  try {
    return await fs.readFile(path, "utf8");
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

/** Readers never see half a file. */
async function writeWhole(path: string, value: unknown): Promise<void> {
  await fs.writeFile(`${path}.tmp`, JSON.stringify(value));
  await fs.rename(`${path}.tmp`, path);
}

/**
 * For the sender that has the Issue lock: the answer of the last owner, if any.
 * Otherwise no later owner can take the request.
 */
export async function claimRequest(
  dir: string,
  id: string,
): Promise<StepAnswer | undefined> {
  const text = await readText(file(dir, id, ".answer"));
  if (text !== undefined) return JSON.parse(text) as StepAnswer;
  await removeRequest(dir, id);
  return undefined;
}

async function removeRequest(dir: string, id: string): Promise<void> {
  for (const suffix of ["", ".taken", ".answer", ".withdrawn"] as const)
    await fs.rm(file(dir, id, suffix), { force: true });
}

/**
 * Writes `<id>.json`, and waits for `<id>.answer.json`.
 * `own` runs about once a second. It returns an answer when the caller could
 * take the lock and settle the request itself.
 */
export async function sendRequest(
  dir: string,
  request: StepRequest & { request: string },
  options: {
    own?: () => Promise<StepAnswer | undefined>;
    /** Default 30 seconds. After it, an untaken request is withdrawn. */
    takeMs?: number;
    signal?: AbortSignal;
  } = {},
): Promise<StepAnswer> {
  const id = request.request;
  const withdraw = () => rename(file(dir, id), file(dir, id, ".withdrawn"));
  await fs.mkdir(dir, { recursive: true });
  await writeWhole(file(dir, id), request);
  const deadline = Date.now() + (options.takeMs ?? TAKE_MS);
  let taken = false;
  try {
    for (;;) {
      const text = await readText(file(dir, id, ".answer"));
      if (text !== undefined) return JSON.parse(text) as StepAnswer;
      const own = await options.own?.();
      if (own) return own;
      if (options.signal?.aborted) {
        taken ||= !(await withdraw());
        return {
          ok: false,
          reason: taken
            ? "Stopped waiting. The change can still happen."
            : "Stopped before the request was taken.",
        };
      }
      if (!taken && Date.now() >= deadline) {
        if (await withdraw())
          return {
            ok: false,
            reason:
              "The process that runs this issue does not serve step commands. Nothing changed.",
          };
        // A guard can be slow, so a taken request has no limit.
        taken = true;
      }
      await delay(POLL_MS, undefined, {
        ...(options.signal ? { signal: options.signal } : {}),
      }).catch(() => {});
    }
  } finally {
    // The owner still needs the files of a request that it works on.
    if (!(taken && options.signal?.aborted)) await removeRequest(dir, id);
  }
}

/**
 * Takes requests by a rename to `<id>.taken.json`. Resolves after it has settled
 * the requests that a dead process had taken. The result stops the server.
 */
export async function serveRequests(
  dir: string,
  answer: (request: StepRequest) => Promise<StepAnswer>,
  warn: (line: string) => void = () => {},
): Promise<() => Promise<void>> {
  await fs.mkdir(dir, { recursive: true });
  /** Taken requests without a written answer, with the answer when known. */
  const open = new Map<string, StepAnswer | undefined>();
  const settle = async (id: string) => {
    let result = open.get(id);
    if (!result) {
      const text = await readText(file(dir, id, ".taken"));
      if (text === undefined) {
        open.delete(id);
        return;
      }
      try {
        result = await answer(parseRequest(text));
      } catch (error) {
        result = { ok: false, reason: errorMessage(error) };
      }
      open.set(id, result);
      try {
        await publish(id, result);
      } catch (error) {
        warn(
          `Warning: the answer of a step command is not written yet: ${errorMessage(error)}`,
        );
      }
    } else await publish(id, result);
  };
  const publish = async (id: string, result: StepAnswer) => {
    await writeWhole(file(dir, id, ".answer"), result);
    open.delete(id);
  };
  const names = await fs.readdir(dir);
  for (const name of names) {
    const id = TAKEN.exec(name)?.[1];
    if (!id || names.includes(`${id}.answer.json`)) continue;
    open.set(id, undefined);
    await settle(id);
  }
  const scan = async () => {
    // One answer that still fails must not hold back the other requests.
    for (const id of [...open.keys()]) await settle(id).catch(() => {});
    for (const name of await fs.readdir(dir)) {
      const id = PENDING.exec(name)?.[1];
      if (id && (await rename(file(dir, id), file(dir, id, ".taken")))) {
        open.set(id, undefined);
        await settle(id);
      }
    }
  };
  await scan();
  const stop = new AbortController();
  const serving = (async () => {
    while (!stop.signal.aborted) {
      await delay(POLL_MS, undefined, { signal: stop.signal }).catch(() => {});
      // A failed scan must not end the run. The next one tries again.
      if (!stop.signal.aborted) await scan().catch(() => {});
    }
  })();
  return async () => {
    stop.abort();
    await serving;
  };
}

function parseRequest(text: string): StepRequest {
  const value: unknown = JSON.parse(text);
  const isText = (field: unknown) => typeof field === "string" && field !== "";
  const maybeText = (field: unknown) =>
    field === undefined || typeof field === "string";
  if (
    !isRecord(value) ||
    !isText(value.runId) ||
    !Number.isSafeInteger(value.visit) ||
    !isText(value.request) ||
    !maybeText(value.note) ||
    !(value.kind === "set"
      ? isText(value.step)
      : value.kind === "end" &&
        isText(value.exit) &&
        (value.by === "agent" || value.by === "maintainer"))
  )
    throw new Error("The step request is damaged.");
  return value as StepRequest;
}
