import type { Issue } from "./types.ts";

/** The valid colours of raw host labels, as `#rrggbb` in lower case. */
export function labelColors(
  labels: readonly { name: string; color?: unknown }[],
): Pick<Issue, "labelColors"> {
  const entries = labels.flatMap(({ name, color }) => {
    const hex =
      typeof color === "string" && /^#?([0-9a-f]{6})$/i.exec(color)?.[1];
    return hex ? [[name, `#${hex.toLowerCase()}`] as const] : [];
  });
  // fromEntries stores a label named `__proto__` as a normal key.
  return entries.length ? { labelColors: Object.fromEntries(entries) } : {};
}
