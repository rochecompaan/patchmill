import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { HostProviderId } from "../host/types.ts";

export const CONFIG_FILE = "patchmill.config.json";
export type LabelsConfig = {
  ready: string;
  inProgress: string;
  needsInfo: string;
  done: string;
  unsuitable: string;
  /** The Approval choice of one issue: a human sets these. Not a status. */
  requireSpecApproval: string;
  skipSpecApproval: string;
  requirePlanApproval: string;
  skipPlanApproval: string;
  /** The opt-in label for a system design page at Planning: a human sets it. Not a status. */
  includeSystemDesignPage: string;
};
export type PatchmillConfig = {
  cleanupHook?: string;
  /** A Bash script that Patchmill runs once in each new issue worktree. */
  setupHook?: string;
  /** A script that sets the order in which Patchmill starts eligible issues. */
  selectionHook?: string;
  host: { provider: HostProviderId; login: string; trustedAuthors: string[] };
  labels: LabelsConfig;
  paths: {
    specsDir: string;
    plansDir: string;
    worktreeDir: string;
    runsDir: string;
  };
  git: { baseBranch: string | null };
  skills: {
    triage: string;
    planning: string;
    implementation: string;
    retro: string;
    /** Deprecated: the Selection skill, or null. `selectionHook` replaces it. */
    selection: string | null;
  };
  pi: {
    agentDir: string;
    /** The Session cap in minutes, or null for no cap. */
    timeoutMinutes: number | null;
    /** Default timeout of an agent `bash` call. 0 turns it off. */
    commandTimeoutMinutes: number;
    /** Longest timeout of an agent `bash` call. 0 turns it off. */
    maxCommandTimeoutMinutes: number;
    /** Quiet time before a Stall stop in an unattended planning or implementation session. 0 turns it off. */
    stallStopMinutes: number;
    /** The Stall that ends the Run attempt. 0 turns the count off. */
    maxStalls: number;
  };
  workflow: {
    stateTracking: "labels" | "local" | "control-plane";
    specApproval: { required: boolean };
    planApproval: { required: boolean };
  };
  /** Opt-in draft pull requests for unattended runs and the first dialog option. */
  draftPullRequests: { planning: boolean; implementation: boolean };
  retro: { unattended: RetroMode };
  /** The largest number of review rounds in one run of the PR review loop. */
  review: { maxRounds: number };
  run: RunConfig;
  /** Where clients reach the Control plane. Only for control-plane mode. */
  controlPlane: { url: string | null };
};
/** Whether an unattended Run attempt runs a Retro at an Issue run end. */
export type RetroMode = "off" | "findings-only" | "file-issues";
export const RETRO_MODES: readonly RetroMode[] = [
  "off",
  "findings-only",
  "file-issues",
];
export type BackoffSettings = { initialSeconds: number; maxSeconds: number };
export type RunConfig = {
  triageIntervalMinutes: number;
  /** Minimum minutes between two Conflict resolutions of one pull request. */
  conflictRetryMinutes: number;
  idleBackoff: BackoffSettings;
  errorBackoff: BackoffSettings;
  /** The next-check time of one waiting assignment in control-plane mode. */
  waitBackoff: BackoffSettings;
};
export const DEFAULT_CONFIG: PatchmillConfig = {
  host: { provider: "github-gh", login: "", trustedAuthors: [] },
  labels: {
    ready: "agent-ready",
    inProgress: "in-progress",
    needsInfo: "needs-info",
    done: "agent-done",
    unsuitable: "agent-unsuitable",
    requireSpecApproval: "require-spec-approval",
    skipSpecApproval: "skip-spec-approval",
    requirePlanApproval: "require-plan-approval",
    skipPlanApproval: "skip-plan-approval",
    includeSystemDesignPage: "include-system-design-page",
  },
  paths: {
    specsDir: "docs/specs",
    plansDir: "docs/plans",
    worktreeDir: ".worktrees",
    runsDir: ".patchmill/runs",
  },
  git: { baseBranch: null },
  skills: {
    triage: ".patchmill/skills/patchmill-issue-triage",
    planning: ".patchmill/skills/patchmill-planning",
    implementation: ".patchmill/skills/patchmill-implementation",
    retro: ".patchmill/skills/patchmill-retro",
    selection: null,
  },
  pi: {
    agentDir: ".patchmill/pi-agent",
    timeoutMinutes: null,
    commandTimeoutMinutes: 20,
    maxCommandTimeoutMinutes: 25,
    stallStopMinutes: 10,
    maxStalls: 3,
  },
  workflow: {
    stateTracking: "labels",
    specApproval: { required: false },
    planApproval: { required: false },
  },
  draftPullRequests: { planning: false, implementation: false },
  retro: { unattended: "off" },
  review: { maxRounds: 5 },
  run: {
    triageIntervalMinutes: 5,
    conflictRetryMinutes: 30,
    idleBackoff: { initialSeconds: 60, maxSeconds: 900 },
    errorBackoff: { initialSeconds: 30, maxSeconds: 1800 },
    waitBackoff: { initialSeconds: 60, maxSeconds: 900 },
  },
  controlPlane: { url: null },
};
export class ConfigError extends Error {}

type Kind =
  | "string"
  | "number"
  | "boolean"
  | "string[]"
  | "string|null"
  | "number|null";
const schema: { path: string; kind: Kind }[] = [
  { path: "cleanupHook", kind: "string" },
  { path: "setupHook", kind: "string" },
  { path: "selectionHook", kind: "string" },
  { path: "host.provider", kind: "string" },
  { path: "host.login", kind: "string" },
  { path: "host.trustedAuthors", kind: "string[]" },
  { path: "labels.ready", kind: "string" },
  { path: "labels.inProgress", kind: "string" },
  { path: "labels.needsInfo", kind: "string" },
  { path: "labels.done", kind: "string" },
  { path: "labels.unsuitable", kind: "string" },
  { path: "labels.requireSpecApproval", kind: "string" },
  { path: "labels.skipSpecApproval", kind: "string" },
  { path: "labels.requirePlanApproval", kind: "string" },
  { path: "labels.skipPlanApproval", kind: "string" },
  { path: "labels.includeSystemDesignPage", kind: "string" },
  { path: "paths.specsDir", kind: "string" },
  { path: "paths.plansDir", kind: "string" },
  { path: "paths.worktreeDir", kind: "string" },
  { path: "paths.runsDir", kind: "string" },
  { path: "git.baseBranch", kind: "string|null" },
  { path: "skills.triage", kind: "string" },
  { path: "skills.planning", kind: "string" },
  { path: "skills.implementation", kind: "string" },
  { path: "skills.retro", kind: "string" },
  { path: "skills.selection", kind: "string|null" },
  { path: "pi.agentDir", kind: "string" },
  { path: "pi.timeoutMinutes", kind: "number|null" },
  { path: "pi.commandTimeoutMinutes", kind: "number" },
  { path: "pi.maxCommandTimeoutMinutes", kind: "number" },
  { path: "pi.stallStopMinutes", kind: "number" },
  { path: "pi.maxStalls", kind: "number" },
  { path: "workflow.stateTracking", kind: "string" },
  { path: "workflow.specApproval.required", kind: "boolean" },
  { path: "workflow.planApproval.required", kind: "boolean" },
  { path: "draftPullRequests.planning", kind: "boolean" },
  { path: "draftPullRequests.implementation", kind: "boolean" },
  { path: "retro.unattended", kind: "string" },
  { path: "review.maxRounds", kind: "number" },
  { path: "run.triageIntervalMinutes", kind: "number" },
  { path: "run.conflictRetryMinutes", kind: "number" },
  { path: "run.idleBackoff.initialSeconds", kind: "number" },
  { path: "run.idleBackoff.maxSeconds", kind: "number" },
  { path: "run.errorBackoff.initialSeconds", kind: "number" },
  { path: "run.errorBackoff.maxSeconds", kind: "number" },
  { path: "run.waitBackoff.initialSeconds", kind: "number" },
  { path: "run.waitBackoff.maxSeconds", kind: "number" },
  { path: "controlPlane.url", kind: "string|null" },
];

const MAX_WAIT_SECONDS = Math.floor((2 ** 31 - 1) / 1000);

function checkRun(run: RunConfig) {
  const positive = (path: string, value: number) => {
    if (!Number.isFinite(value) || value <= 0)
      throw new ConfigError(`Invalid value for run.${path}: use a number > 0`);
  };
  positive("triageIntervalMinutes", run.triageIntervalMinutes);
  positive("conflictRetryMinutes", run.conflictRetryMinutes);
  for (const key of ["idleBackoff", "errorBackoff", "waitBackoff"] as const) {
    positive(`${key}.initialSeconds`, run[key].initialSeconds);
    positive(`${key}.maxSeconds`, run[key].maxSeconds);
    // Node runs a longer timer after 1 ms, which would make backoff a tight loop.
    if (run[key].maxSeconds > MAX_WAIT_SECONDS)
      throw new ConfigError(
        `Invalid value for run.${key}.maxSeconds: use at most ${MAX_WAIT_SECONDS}`,
      );
    if (run[key].maxSeconds < run[key].initialSeconds)
      throw new ConfigError(
        `Invalid value for run.${key}.maxSeconds: it must be at least run.${key}.initialSeconds`,
      );
  }
}

function checkReview({ maxRounds }: PatchmillConfig["review"]) {
  if (!Number.isInteger(maxRounds) || maxRounds < 1 || maxRounds > 20)
    throw new ConfigError(
      "Invalid value for review.maxRounds: use a whole number from 1 to 20",
    );
}

/** Pi rejects a `bash` timeout above 2^31 - 1 ms. */
const MAX_COMMAND_TIMEOUT_MINUTES = 35791;

function checkPi(pi: PatchmillConfig["pi"]) {
  if (
    pi.timeoutMinutes !== null &&
    (!Number.isFinite(pi.timeoutMinutes) ||
      pi.timeoutMinutes <= 0 ||
      pi.timeoutMinutes > MAX_COMMAND_TIMEOUT_MINUTES)
  )
    throw new ConfigError(
      `Invalid value for pi.timeoutMinutes: use null for no cap, or a number greater than 0 and at most ${MAX_COMMAND_TIMEOUT_MINUTES}`,
    );
  if (
    !Number.isFinite(pi.stallStopMinutes) ||
    pi.stallStopMinutes < 0 ||
    pi.stallStopMinutes > MAX_COMMAND_TIMEOUT_MINUTES
  )
    throw new ConfigError(
      `Invalid value for pi.stallStopMinutes: use a number from 0 to ${MAX_COMMAND_TIMEOUT_MINUTES}`,
    );
  if (!Number.isInteger(pi.maxStalls) || pi.maxStalls < 0 || pi.maxStalls > 100)
    throw new ConfigError(
      "Invalid value for pi.maxStalls: use a whole number from 0 to 100",
    );
  for (const key of [
    "commandTimeoutMinutes",
    "maxCommandTimeoutMinutes",
  ] as const) {
    const value = pi[key];
    if (
      !Number.isFinite(value) ||
      value < 0 ||
      value > MAX_COMMAND_TIMEOUT_MINUTES
    )
      throw new ConfigError(
        `Invalid value for pi.${key}: use a number from 0 to ${MAX_COMMAND_TIMEOUT_MINUTES}`,
      );
  }
  if (
    pi.commandTimeoutMinutes > 0 &&
    pi.maxCommandTimeoutMinutes > 0 &&
    pi.commandTimeoutMinutes > pi.maxCommandTimeoutMinutes
  )
    throw new ConfigError(
      "Invalid value for pi.commandTimeoutMinutes: it must be at most pi.maxCommandTimeoutMinutes, or set one of them to 0",
    );
}

/**
 * Checks a Control plane URL: http or https, without user information, query,
 * or fragment. Returns the URL as given.
 */
export function checkControlPlaneUrl(value: string, source: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ConfigError(
      `Invalid value for ${source}: use an http or https URL`,
    );
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new ConfigError(
      `Invalid value for ${source}: use an http or https URL`,
    );
  if (url.username || url.password || url.search || url.hash)
    throw new ConfigError(
      `Invalid value for ${source}: use a URL without user information, query, or fragment`,
    );
  return value;
}

function checkControlPlane(config: PatchmillConfig) {
  const { url } = config.controlPlane;
  if (url === null) return;
  if (config.workflow.stateTracking !== "control-plane")
    throw new ConfigError(
      'Invalid key controlPlane.url: use it only with workflow.stateTracking "control-plane"',
    );
  checkControlPlaneUrl(url, "controlPlane.url");
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function matches(value: unknown, kind: Kind): boolean {
  if (kind === "string[]") {
    return (
      Array.isArray(value) && value.every((item) => typeof item === "string")
    );
  }
  if (kind === "string|null")
    return value === null || typeof value === "string";
  if (kind === "number|null")
    return value === null || typeof value === "number";
  return typeof value === kind;
}

export function parseConfig(raw: unknown): PatchmillConfig {
  if (!isObject(raw)) throw new ConfigError("Config must be an object");
  const config = structuredClone(DEFAULT_CONFIG);
  function walk(
    input: Record<string, unknown>,
    target: Record<string, unknown>,
    prefix: string,
  ) {
    for (const [key, value] of Object.entries(input)) {
      const path = prefix ? `${prefix}.${key}` : key;
      if (key.includes("."))
        throw new ConfigError(`Unknown config key: ${path}`);
      // Accept retired generated settings on upgrade, without retaining or using them.
      if (
        /^labels\.(blocked|specReview|specApproved|planReview|planApproved|specExplainer)$/.test(
          path,
        )
      ) {
        if (typeof value !== "string")
          throw new ConfigError(`Invalid type for ${path}`);
        continue;
      }
      const leaf = schema.find((entry) => entry.path === path);
      if (leaf) {
        if (!matches(value, leaf.kind))
          throw new ConfigError(`Invalid type for ${path}`);
        if (
          path === "host.provider" &&
          value !== "github-gh" &&
          value !== "forgejo-tea"
        ) {
          throw new ConfigError(`Invalid value for ${path}`);
        }
        if (
          (path === "setupHook" || path === "selectionHook") &&
          (value as string).trim() === ""
        ) {
          throw new ConfigError(
            `Invalid value for ${path}: use a script path, or omit it`,
          );
        }
        if (
          path === "workflow.stateTracking" &&
          value !== "labels" &&
          value !== "local" &&
          value !== "control-plane"
        ) {
          throw new ConfigError(`Invalid value for ${path}`);
        }
        if (
          path === "retro.unattended" &&
          !RETRO_MODES.includes(value as RetroMode)
        ) {
          throw new ConfigError(
            `Invalid value for ${path}: use ${RETRO_MODES.join(", ")}`,
          );
        }
        target[key] = structuredClone(value);
      } else if (schema.some((entry) => entry.path.startsWith(`${path}.`))) {
        if (!isObject(value))
          throw new ConfigError(`Expected object for ${path}`);
        walk(value, target[key] as Record<string, unknown>, path);
      } else {
        throw new ConfigError(`Unknown config key: ${path}`);
      }
    }
  }
  walk(raw, config, "");
  checkRun(config.run);
  checkControlPlane(config);
  checkPi(config.pi);
  checkReview(config.review);
  // Every label key, not only statuses: a status must never share an approval
  // label or the system design page label. The key order sets which pair the message names.
  const keys = Object.keys(DEFAULT_CONFIG.labels) as (keyof LabelsConfig)[];
  for (const [index, first] of keys.entries()) {
    for (const second of keys.slice(index + 1)) {
      if (
        config.labels[first].toLowerCase() ===
        config.labels[second].toLowerCase()
      ) {
        throw new ConfigError(
          `Workflow labels must be distinct: labels.${first} and labels.${second} are both "${config.labels[first]}".`,
        );
      }
    }
  }
  return config;
}

function readConfigError(file: string, error: unknown): ConfigError {
  if ((error as NodeJS.ErrnoException).code === "ENOENT")
    return new ConfigError(`Missing ${file}; run patchmill init`);
  return new ConfigError(`Cannot read ${file}: ${String(error)}`);
}

function parseConfigText(file: string, text: string): PatchmillConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ConfigError(`Invalid JSON in ${file}`);
  }
  if (!isObject(raw)) throw new ConfigError(`Expected an object in ${file}`);
  return parseConfig(raw);
}

export async function loadConfig(repoRoot: string): Promise<PatchmillConfig> {
  const file = join(repoRoot, CONFIG_FILE);
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    throw readConfigError(file, error);
  }
  return parseConfigText(file, text);
}

/** `loadConfig` without awaiting, for start-up paths that must not yield. */
export function loadConfigSync(repoRoot: string): PatchmillConfig {
  const file = join(repoRoot, CONFIG_FILE);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    throw readConfigError(file, error);
  }
  return parseConfigText(file, text);
}

export function trustedAuthors(config: PatchmillConfig, login = ""): string[] {
  const identities = [login];
  if (config.host.provider === "github-gh") identities.push(config.host.login);
  return [
    ...new Set([...identities.filter(Boolean), ...config.host.trustedAuthors]),
  ];
}
