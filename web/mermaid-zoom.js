// Full-screen view of one rendered Mermaid diagram. One modal dialog per
// document shows a copy of the diagram image, fitted to the screen or at its
// actual size. It opens above the document viewer, and Escape closes only it.

/**
 * @typedef {{ dialog: HTMLDialogElement, title: HTMLHeadingElement,
 *             size: HTMLButtonElement, close: HTMLButtonElement,
 *             body: HTMLDivElement, opener: HTMLElement | null }} ZoomView
 */

/** @type {WeakMap<Document, ZoomView>} */
const views = new WeakMap();

/** @param {ZoomView} zoom @param {boolean} actual */
function setActual(zoom, actual) {
  zoom.dialog.classList.toggle("is-actual", actual);
  zoom.size.setAttribute("aria-pressed", String(actual));
}

/**
 * @template {keyof HTMLElementTagNameMap} K
 * @param {Document} doc @param {K} tag @param {string} className
 * @returns {HTMLElementTagNameMap[K]}
 */
function make(doc, tag, className) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  return node;
}

/** @param {Document} doc @returns {ZoomView} */
function view(doc) {
  const existing = views.get(doc);
  if (existing) return existing;
  const dialog = make(doc, "dialog", "mermaid-zoom");
  dialog.setAttribute("aria-labelledby", "mz-title");
  const head = make(doc, "div", "mz-head");
  const title = make(doc, "h2", "");
  title.id = "mz-title";
  const size = make(doc, "button", "btn btn-sm");
  size.type = "button";
  size.dataset.mz = "size";
  size.textContent = "Actual size";
  const close = make(doc, "button", "vw-close mz-close");
  close.type = "button";
  close.dataset.mz = "close";
  close.setAttribute("aria-label", "Close full-screen view");
  close.textContent = "×";
  head.append(title, size, close);
  // The body scrolls at actual size, so keyboard users can focus it to pan.
  const body = make(doc, "div", "mz-body");
  body.tabIndex = 0;
  body.setAttribute("role", "group");
  dialog.append(head, body);
  /** @type {ZoomView} */
  const zoom = { dialog, title, size, close, body, opener: null };
  size.addEventListener("click", () =>
    setActual(zoom, !dialog.classList.contains("is-actual")),
  );
  close.addEventListener("click", () => dialog.close());
  // The close event fires in a later task. If another diagram opened in the
  // meantime, it owns the view now.
  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    body.replaceChildren();
    const opener = zoom.opener;
    zoom.opener = null;
    if (opener?.isConnected) opener.focus({ preventScroll: true });
  });
  doc.body.append(dialog);
  views.set(doc, zoom);
  return zoom;
}

/**
 * Shows `img` full screen, fitted to the screen. Closing the view returns
 * focus to `opener`.
 * @param {HTMLImageElement} img
 * @param {HTMLElement} opener
 */
export function openMermaidZoom(img, opener) {
  const zoom = view(img.ownerDocument);
  const copy = make(img.ownerDocument, "img", "");
  copy.alt = img.alt;
  if (img.width && img.height) {
    copy.width = img.width;
    copy.height = img.height;
  }
  copy.src = img.src;
  zoom.title.textContent = img.alt;
  zoom.body.setAttribute("aria-label", `Diagram: ${img.alt}`);
  zoom.body.replaceChildren(copy);
  setActual(zoom, false);
  zoom.opener = opener;
  if (!zoom.dialog.open) zoom.dialog.showModal();
  zoom.close.focus();
}

/**
 * Closes the full-screen view when it shows one of `sources`, for example
 * because the document view that owns those images went away.
 * @param {Document} doc @param {Iterable<string>} sources
 */
export function closeMermaidZoom(doc, sources) {
  const zoom = views.get(doc);
  if (!zoom?.dialog.open) return;
  const shown = zoom.body.querySelector("img")?.getAttribute("src");
  if (shown && new Set(sources).has(shown)) zoom.dialog.close();
}
