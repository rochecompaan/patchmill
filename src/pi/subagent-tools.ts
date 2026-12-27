/**
 * The tools that pi-subagents gives a session. A contract test compares this
 * list with the installed package.
 */
export const SUBAGENT_TOOLS: readonly string[] = [
  "subagent",
  "subagent_agents",
  "subagent_status",
  "subagent_steer",
  "subagent_resume",
  "subagent_stop",
  "subagent_wait",
  "subagent_reply",
  "subagent_workflow",
];

/** The tools that can start a run. In pi-subagents 0.90, `subagent` was the
 * only one. */
export const SUBAGENT_START_TOOLS: ReadonlySet<string> = new Set([
  "subagent",
  "subagent_resume",
  "subagent_workflow",
]);
