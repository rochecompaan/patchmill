import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { Issue } from "../host/types.ts";
import type { Facts } from "./facts.ts";
import type { Derived, Phase } from "./phase.ts";
import type { PiUsage } from "./pi-cost.ts";
import type { PhaseLiveness, StallNotice } from "./stall-supervisor.ts";
import type { StallCall } from "./stall-watch.ts";
import {
  callTool,
  callWhere,
  durationText,
  isTopSession,
} from "./stall-text.ts";
import {
  cleanValue,
  renderTerminalDocument,
  type TerminalSection,
  type TerminalListItem,
  type TerminalResultSeverity,
} from "./terminal-layout.ts";

export type RunDisplay = {
  label: string;
  severity: TerminalResultSeverity;
  issue?: Issue;
  /** Why selection picked the issue, shown in a dry run. */
  selectionReason?: string;
  facts?: Facts;
  transition?: Derived | "ambiguous-branches";
  outcomeLabel?: string;
  summary?: string;
  warnings?: string[];
  logPath?: string;
  sessionPath?: string;
  cost?: string;
  elapsedSeconds?: number;
  usage?: PiUsage;
};

export function formatRunResult(
  display: RunDisplay,
  options = {
    width: process.stdout.columns ?? 80,
    color: Boolean(process.stdout.isTTY) && !("NO_COLOR" in process.env),
  },
): string {
  const sections: TerminalSection[] = [];
  const fields = (heading: string, entries: [string, string | undefined][]) => {
    sections.push({
      heading,
      blocks: [
        {
          kind: "fields",
          fields: entries.flatMap(([label, text]) =>
            text
              ? [
                  {
                    label,
                    value: {
                      text,
                      role: [
                        "Branch",
                        "Worktree",
                        "Log",
                        "Pi sessions",
                      ].includes(label)
                        ? ("path" as const)
                        : ("plain" as const),
                    },
                  },
                ]
              : [],
          ),
        },
      ],
    });
  };
  if (display.summary)
    sections.push({
      heading: "Summary",
      blocks: [{ kind: "value", value: { text: display.summary } }],
    });
  if (display.issue)
    fields("Issue and workspace", [
      ["Issue", `#${display.issue.number}`],
      ["Title", display.issue.title],
      ["Selection", display.selectionReason],
      ["Outcome", display.outcomeLabel],
      ["Branch", display.facts?.branch],
      ["Worktree", display.facts?.worktree],
    ]);
  if (display.facts?.pullRequest)
    sections.push({
      heading: "Pull request",
      blocks: [
        {
          kind: "value",
          value: { text: display.facts.pullRequest.url, role: "url" },
        },
      ],
    });
  const parentSpec = display.facts?.parentSpec;
  const artifacts: TerminalListItem[] = [
    ["Specification", display.facts?.specPath],
    ["Implementation plan", display.facts?.planPath],
  ].flatMap(([label, text]) =>
    text
      ? [
          {
            value: { text: label! },
            details: [{ value: { text, role: "path" as const } }],
          },
        ]
      : [],
  );
  if (parentSpec)
    artifacts.unshift({
      value: { text: "Parent specification" },
      details: [
        { value: { text: parentSpec.path, role: "path" as const } },
        { value: { text: `from #${parentSpec.issue}` } },
      ],
    });
  if (artifacts.length)
    sections.push({
      heading: "Artifacts",
      blocks: [{ kind: "list", marker: "•", items: artifacts }],
    });
  const transition = display.transition;
  if (transition)
    fields(
      "Transition",
      transition === "ambiguous-branches"
        ? [["Stopped", "Several issue branches exist"]]
        : transition.kind === "phase"
          ? [["Next phase", transition.phase]]
          : [
              [
                "Next outcome",
                transition.label === "done"
                  ? "Already merged"
                  : transition.label === "needsInfo"
                    ? "Needs information"
                    : display.facts?.stage === "plan"
                      ? "Plan approval required"
                      : "Specification approval required",
              ],
            ],
    );
  if (display.warnings?.length)
    sections.push({
      heading: "Warnings",
      blocks: [
        {
          kind: "list",
          marker: "!",
          markerSeverity: "warning",
          items: display.warnings.map((text) => ({ value: { text } })),
        },
      ],
    });
  if (display.logPath || display.sessionPath)
    fields("Run files", [
      ["Log", display.logPath],
      ["Pi sessions", display.sessionPath],
    ]);
  if (display.cost)
    sections.push({
      heading: "Usage",
      blocks: [{ kind: "value", value: { text: display.cost } }],
    });
  return renderTerminalDocument({
    ...options,
    label: display.label,
    severity: display.severity,
    sections,
    ...(display.usage ? { totalOutputTokens: display.usage.outputTokens } : {}),
    ...(display.elapsedSeconds === undefined
      ? {}
      : { elapsedSeconds: display.elapsedSeconds }),
  });
}

export function formatPhaseStart(phase: Phase, step: number): string {
  return `${String(step).padStart(2, "0")} ${phase}`;
}

/** The liveness of one phase session, as one terminal line. */
export type LivenessLine = Omit<PhaseLiveness, "calls"> & {
  phase: Phase;
  session: number;
  /** The stall-stop Quiet limit; 0 when no limit applies. */
  quietLimitMs: number;
  /** The tool calls currently open. */
  calls: ReadonlyArray<
    Pick<StallCall, "session" | "run" | "tool" | "command" | "runningMs">
  >;
};

/** Within the last minute, Activity reads as active with its age. */
const ACTIVE_WITHIN_MS = 60_000;
const MAX_LIVENESS_CALLS = 2;

type LivenessCall = LivenessLine["calls"][number];

/** Agent-written call fields, stripped of terminal controls: the line is
 * rewritten in place on a TTY, so a control sequence would act, not print. */
function cleanCall(call: LivenessCall): LivenessCall {
  return {
    ...call,
    session: cleanValue(call.session),
    tool: cleanValue(call.tool),
    ...(call.run !== undefined ? { run: cleanValue(call.run) } : {}),
    ...(call.command !== undefined
      ? { command: cleanValue(call.command) }
      : {}),
  };
}

function livenessCall(raw: LivenessCall): string {
  const call = cleanCall(raw);
  const where = isTopSession(call.session) ? "" : ` in ${callWhere(call)}`;
  return `${callTool(call)} (${durationText(call.runningMs)})${where}`;
}

function countdownText(ms: number): string {
  return ms >= 60_000
    ? `${Math.floor(ms / 60_000)} min`
    : `${Math.floor(ms / 1000)} s`;
}

function activityAge(ageMs: number): string {
  return ageMs <= 1_000 ? "active now" : `active ${durationText(ageMs)} ago`;
}

/** Activity age, and the stall watchdog's countdown once it is worth
 * reading: past a minute of Quiet time, or past half of a shorter limit. */
function activityText(beat: LivenessLine, compact = false): string {
  const age = activityAge(beat.activityAgeMs);
  const limit = beat.quietLimitMs;
  if (limit <= 0)
    return beat.activityAgeMs > ACTIVE_WITHIN_MS
      ? `quiet ${durationText(beat.activityAgeMs)}`
      : age;
  if (beat.quietMs === undefined)
    return `${age} · ${compact ? "held" : "stall watch held by command timeout"}`;
  if (beat.quietMs < Math.min(ACTIVE_WITHIN_MS, limit / 2)) return age;
  // Rounded down, so the countdown never reads as the limit before it acts.
  // A limit that is not whole minutes counts in seconds on both sides.
  const countdown =
    limit % 60_000 === 0
      ? `quiet ${countdownText(beat.quietMs)} of ${durationText(limit)}`
      : `quiet ${Math.floor(beat.quietMs / 1000)} s of ${Math.round(limit / 1000)} s`;
  // Quiet time restarts when a command exemption ends; Activity age does not.
  return beat.activityAgeMs - beat.quietMs < 1_000
    ? countdown
    : `${age} · ${countdown}`;
}

/**
 * One liveness line: "01 planning · 8 min · active 3 s ago · bash `npm test` (40 s)",
 * or "   8 min · active 3 s ago · …" without the phase prefix.
 * Given a width, the line gives up detail in order until it fits: the second
 * call (keeping a "+N more" count), then the first call's command text is
 * shortened, then the count goes, then the command text goes, then a held
 * watchdog is shown as "held". The first call's tool, age and place go last;
 * the display cuts what remains.
 */
export function formatLiveness(
  beat: LivenessLine,
  options: {
    width?: number;
    /** False under a printed phase line: the line is indented instead of
     * repeating the phase prefix. */
    phase?: boolean;
  } = {},
): string {
  const width = options.width ?? Number.POSITIVE_INFINITY;
  const withPhase = options.phase ?? true;
  const full = layout(beat, width, withPhase, false);
  // Last resort before the display cuts the line: a compact held label.
  return visibleWidth(full) <= width || beat.quietMs !== undefined
    ? full
    : layout(beat, width, withPhase, true);
}

function layout(
  beat: LivenessLine,
  width: number,
  withPhase: boolean,
  compact: boolean,
): string {
  const head = [
    ...(withPhase ? [formatPhaseStart(beat.phase, beat.session)] : []),
    durationText(beat.elapsedMs),
    activityText(beat, compact),
  ];
  const indent = withPhase ? "" : "   ";
  const line = (calls: readonly LivenessCall[], more: number) => {
    const shown = calls.map(livenessCall);
    if (more > 0) shown.push(`+${more} more`);
    return `${indent}${[...head, ...(shown.length ? [shown.join("; ")] : [])].join(" · ")}`;
  };
  const all = beat.calls;
  const shown = all.slice(0, MAX_LIVENESS_CALLS);
  const full = line(shown, all.length - shown.length);
  if (visibleWidth(full) <= width || all.length === 0) return full;
  const first = all[0]!;
  const fallbacks = [
    (call: LivenessCall) => line([call], all.length - 1),
    (call: LivenessCall) => line([call], 0),
  ];
  for (const fallback of fallbacks) {
    const one = fallback(first);
    if (visibleWidth(one) <= width) return one;
    if (first.command === undefined) continue;
    const room = width - visibleWidth(fallback({ ...first, command: "" }));
    // Keep a shortened command only when a few characters of it fit.
    if (room < 8) continue;
    const command = cleanValue(first.command).replace(/\s+/g, " ");
    return fallback({ ...first, command: truncateToWidth(command, room, "…") });
  }
  const { command: _command, ...bare } = first;
  return line([bare], 0);
}

export function formatPhaseComplete(
  usage: PiUsage | undefined,
  totalOutputTokens: number,
  elapsedSeconds: number,
): string {
  const tokens = usage
    ? `task ${(usage.outputTokens / 1000).toFixed(1)}k total ${(totalOutputTokens / 1000).toFixed(1)}k`
    : "unavailable";
  return `   tokens: ${tokens}   time elapsed: ${Math.max(0, Math.round(elapsedSeconds))}s`;
}

/** One progress line for a Stall. */
export function formatStall(notice: StallNotice, maxStalls: number): string {
  const { stall } = notice;
  const of = maxStalls > 0 ? ` of ${maxStalls}` : "";
  const calls = stall.calls.length
    ? ` (${stall.calls
        .map((call) =>
          isTopSession(call.session)
            ? callTool(call)
            : `${callTool(call)} in ${callWhere(call)}`,
        )
        .join("; ")})`
    : "";
  const what =
    stall.kind === "stall-stop"
      ? `no activity for ${durationText(stall.quietMs)}${calls}`
      : `command timed out after ${durationText(stall.quietMs)}${calls}`;
  const action = {
    recorded: "The agent continues.",
    recovering: "Recovering in the same session.",
    restarted: "Pi did not answer the stop; restarted it on the same session.",
    blocked: "Stall limit reached; stopping the run.",
  }[notice.action];
  return `   Stall ${stall.number}${of}: ${what}. ${action}`;
}

export function formatRunStart(issue: Issue): string {
  return `issue #${issue.number} · ${cleanValue(issue.title)}`;
}
