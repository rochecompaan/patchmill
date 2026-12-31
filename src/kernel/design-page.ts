import type { Phase } from "./phase.ts";

/** The end of every design page's file name. */
export const DESIGN_PAGE_SUFFIX = "-design-page.html";

/** The version of a page that an approval question and the web app show. */
export const designPageVersion = (blob: string) => blob.slice(0, 7);

/** The path of the design page that belongs to a spec. */
export function designPagePath(specPath: string): string {
  return specPath.replace(/(?:-design)?\.md$/, DESIGN_PAGE_SUFFIX);
}

/** The Design page fact line of a Planning session, or "" for another phase. */
export function designPageFact(input: {
  phase: Phase;
  interactive: boolean;
  /** Whether the issue had a spec when the session started. */
  specExists: boolean;
  issueLabels: readonly string[];
  /** `labels.includeDesignPage`. */
  label: string;
}): string {
  if (input.phase !== "planning") return "";
  const label = input.label.toLowerCase();
  if (input.issueLabels.some((name) => name.toLowerCase() === label))
    return `\n- Design page: the issue has the \`${input.label}\` label. Make a page, as the skill's Design page section says. Do not ask.`;
  if (input.interactive && !input.specExists)
    return "\n- Design page: after you draft the spec, ask the maintainer once with the `patchmill_ask_design_page` tool whether to make a page, as the skill's Design page section says.";
  return "\n- Design page: not requested. Do not make a page unless the maintainer asks for one. If the spec has a page, keep it correct, as the skill's Design page section says.";
}
