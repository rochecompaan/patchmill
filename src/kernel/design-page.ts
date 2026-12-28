/** The end of every design page's file name. */
export const DESIGN_PAGE_SUFFIX = "-design-page.html";

/** The path of the design page that belongs to a spec. */
export function designPagePath(specPath: string): string {
  return specPath.replace(/(?:-design)?\.md$/, DESIGN_PAGE_SUFFIX);
}
