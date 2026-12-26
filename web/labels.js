import { el } from "./dom.js";
/** @typedef {import('../src/web/api-types.ts').Label} Label */

/**
 * White text when its WCAG contrast on the colour is at least 4.5:1, else black.
 * @param {string} color `#rrggbb` @returns {"#ffffff"|"#000000"}
 */
export function labelInk(color) {
  /** @param {number} start */
  const channel = (start) => {
    const value = parseInt(color.slice(start, start + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const luminance =
    0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
  return 1.05 / (luminance + 0.05) >= 4.5 ? "#ffffff" : "#000000";
}

/** @param {Document} doc @param {Label} label */
export function renderLabel(doc, label) {
  const node = el(doc, "span", "label", label.name);
  // Styles cut a long name short, so the tooltip has all of it.
  node.title = label.name;
  if (label.color) {
    node.classList.add("is-colored");
    // The content security policy blocks style attributes, not this call.
    node.style.setProperty("--label", label.color);
    node.style.setProperty("--label-ink", labelInk(label.color));
  }
  return node;
}
