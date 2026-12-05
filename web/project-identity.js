// The browser tab identity of one project: its title and its favicon color.
// See docs/specs/2026-12-05-issue-476-web-ui-per-project-favicon-color-and-page-title-design.md.

/**
 * The favicon colors, in hash order. Each has a contrast of at least 3:1 on
 * light and dark tab strips. The order is part of the contract: a reorder
 * changes the color of every project.
 * @type {readonly string[]}
 */
export const PROJECT_COLORS = Object.freeze([
  "#3b82f6", // blue
  "#e5484d", // red
  "#d9660a", // orange
  "#2b9a40", // green
  "#8b5cf6", // violet
  "#0d9488", // teal
  "#d6409f", // magenta
]);

/** The tan of the default mark: the wheel ring, the spokes and the head. */
const MARK_TAN = /#c4a882/gi;

/**
 * The palette color of a repository. The same name, in any letter case, gets
 * the same color on every reload and server restart.
 * @param {string} name the full repository name, for example `owner/repo`
 * @returns {string}
 */
export function projectColor(name) {
  const text = name.toLowerCase();
  // FNV-1a, 32 bit, over UTF-16 code units.
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  // The MurmurHash3 finalizer mixes the low bits for the small modulus.
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return PROJECT_COLORS[(hash >>> 0) % PROJECT_COLORS.length] ?? "#3b82f6";
}

/**
 * The tab title: `<repo> · Patchmill`, where `<repo>` is the part after the
 * owner, or `Patchmill` without a name.
 * @param {string|null|undefined} name
 * @returns {string}
 */
export function pageTitle(name) {
  const full = name?.trim() ?? "";
  if (!full) return "Patchmill";
  const short = full.slice(full.lastIndexOf("/") + 1) || full;
  return `${short} · Patchmill`;
}

/**
 * Give the tan parts of the mark another color. Other colors stay.
 * @param {string} svg @param {string} color
 * @returns {string}
 */
export function recolorMark(svg, color) {
  return svg.replace(MARK_TAN, color);
}

/**
 * @typedef {object} ProjectIdentityDeps
 * @property {(title: string) => void} setTitle
 * @property {(href: string) => void} setIcon
 * @property {() => Promise<string>} loadMark the text of the default mark SVG
 */

/**
 * Show the repository in the tab title and favicon. A blank name changes
 * nothing, so the tab keeps its identity in loading, error and not-found
 * states, and the defaults of index.html stay until the first name.
 * @param {ProjectIdentityDeps} deps
 * @returns {{show(name: string|null|undefined): void}}
 */
export function createProjectIdentity({ setTitle, setIcon, loadMark }) {
  let shown = "";
  /** @type {Promise<string>|null} */
  let mark = null;
  return {
    show(name) {
      const next = name?.trim() ?? "";
      if (!next || next === shown) return;
      shown = next;
      setTitle(pageTitle(next));
      const pending = (mark ??= loadMark());
      pending.then(
        (svg) => {
          if (shown !== next) return;
          setIcon(
            `data:image/svg+xml,${encodeURIComponent(recolorMark(svg, projectColor(next)))}`,
          );
        },
        () => {
          // Keep the default icon. The next different name tries again.
          if (mark === pending) mark = null;
        },
      );
    },
  };
}
