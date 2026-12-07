/**
 * Removes local roots from text that a host shows: the repository root becomes
 * a relative path and the home directory becomes `~`. Other absolute paths stay.
 */
export function redactLocalPaths(
  text: string,
  roots: { repoRoot: string; home: string },
): string {
  const named = [
    { root: trimSlash(roots.repoRoot), repository: true },
    { root: trimSlash(roots.home), repository: false },
  ]
    .filter(({ root }) => root !== "")
    .sort((a, b) => b.root.length - a.root.length);
  let result = text;
  for (const { root, repository } of named) {
    result = repository
      ? result.replace(
          new RegExp(
            `${LEFT}${escape(root)}(?:(\\/)(?=[\\w.~-])|\\/?(?=$|[^\\w.-]|\\.(?![\\w-])))`,
            "g",
          ),
          (_match, slash: string | undefined) => (slash ? "" : "./"),
        )
      : result.replace(new RegExp(`${LEFT}${escape(root)}${RIGHT}`, "g"), "~");
  }
  return result;
}

/** No character before the root that could continue a path or URL segment. */
const LEFT = "(?<![\\w.~/-])";
/** The root ends at a separator, the end, or a character outside a name. */
const RIGHT = "(?=\\/|$|[^\\w.-]|\\.(?![\\w-]))";

function trimSlash(root: string): string {
  return root.replace(/\/+$/, "");
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
