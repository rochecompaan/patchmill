import type { Phase } from "./phase.ts";

/**
 * What Planning does about a spec explainer: make one because the issue has
 * the opt-in label, ask the maintainer, or do neither.
 */
export type SpecExplainerRequest = "label" | "ask" | "none";

/**
 * Whether Planning makes a spec explainer, asks for one, or does neither.
 * Only Planning sessions get a request. The opt-in label wins in every run
 * mode; without it, only an interactive session asks. The label match
 * ignores letter case, like host label names.
 */
export function specExplainerRequest(input: {
  phase: Phase;
  interactive: boolean;
  issueLabels: readonly string[];
  /** `labels.specExplainer`; absent means "none". */
  label: string | undefined;
}): SpecExplainerRequest {
  if (input.phase !== "planning" || !input.label) return "none";
  const wanted = input.label.toLowerCase();
  if (input.issueLabels.some((name) => name.toLowerCase() === wanted))
    return "label";
  return input.interactive ? "ask" : "none";
}

const EACH_SPEC =
  "for each spec that you write or materially revise, as the skill's Spec explainer section says";

/** The envelope fact line for a request, or "" for `none`. */
export function specExplainerFact(
  request: SpecExplainerRequest,
  label: string,
): string {
  switch (request) {
    case "label":
      return `\n- Spec explainer: the issue has the \`${label}\` label. Make an explainer ${EACH_SPEC}. Do not ask.`;
    case "ask":
      return `\n- Spec explainer: ask the maintainer with the \`patchmill_ask_spec_explainer\` tool whether they want an explainer ${EACH_SPEC}.`;
    case "none":
      return "";
  }
}
