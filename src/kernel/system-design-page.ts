import type { Phase } from "./phase.ts";

/** Whether a path has the name of a system design page. Matches both names. */
export const isSystemDesignPage = (path: string) =>
  path.endsWith("-design-page.html");

/** The version of a page that an approval question and the web app show. */
export const systemDesignPageVersion = (blob: string) => blob.slice(0, 7);

/**
 * The possible paths of the system design page that belongs to a spec: the
 * current name, then the first name, which older pages keep.
 */
export function systemDesignPagePaths(specPath: string): string[] {
  const base = specPath.replace(/(?:-design)?\.md$/, "");
  return [`${base}-system-design-page.html`, `${base}-design-page.html`];
}

/** The System design page fact line of a Planning session, or "" for another phase. */
export function systemDesignPageFact(input: {
  phase: Phase;
  interactive: boolean;
  /** Whether the issue had a spec when the session started. */
  specExists: boolean;
  issueLabels: readonly string[];
  /** `labels.includeSystemDesignPage`. */
  label: string;
}): string {
  if (input.phase !== "planning") return "";
  const label = input.label.toLowerCase();
  if (input.issueLabels.some((name) => name.toLowerCase() === label))
    return `\n- System design page: the issue has the \`${input.label}\` label. Make a page, as the skill's System design page section says. Do not ask.`;
  if (input.interactive && !input.specExists)
    return "\n- System design page: after you draft the spec, ask the maintainer once with the `patchmill_ask_system_design_page` tool whether to make a page, as the skill's System design page section says.";
  return "\n- System design page: not requested. Do not make a page unless the maintainer asks for one. If the spec has a page, keep it correct, as the skill's System design page section says.";
}
