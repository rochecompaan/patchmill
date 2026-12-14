import type { TriageGate } from "./shell.ts";

/** A Triage gate that never grants. Control-plane runners do not triage yet (#361). */
export const NO_TRIAGE_GATE: TriageGate = {
  tryGrant: async () => undefined,
};
