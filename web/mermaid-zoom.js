// Full-screen view of one rendered Mermaid diagram. One modal dialog per
// document shows a copy of the diagram image, fitted to the screen or at its
// actual size. It opens above the document viewer, and Escape closes only it.

/** @type {WeakMap<Document, HTMLDialogElement>} */
const views = new WeakMap();
/** @type {WeakMap<HTMLDialogElement, HTMLElement>} */
const openers = new WeakMap();

/** @param {HTMLDialogElement} dialog @param {boolean} actual */
function setActual(dialog, actual) {
  dialog.classList.toggle("is-actual", actual);
  const size = dialog.querySelector('[data-mz="size"]');
  if (!size) return;
  size.textContent = actual ? "Fit to screen" : "Actual size";
  size.setAttribute("aria-pressed", String(actual));
}

/** @param {Document} doc */
function view(doc) {
  const existing = views.get(doc);
  if (existing) return existing;
  const dialog = doc.createElement("dialog");
  dialog.className = "mermaid-zoom";
  dialog.setAttribute("aria-labelledby", "mz-title");
  const head = doc.createElement("div");
  head.className = "mz-head";
  const title = doc.createElement("h2");
  title.id = "mz-title";
  const size = doc.createElement("button");
  size.type = "button";
  size.className = "btn btn-sm";
  size.dataset.mz = "size";
  const close = doc.createElement("button");
  close.type = "button";
  close.className = "vw-close mz-close";
  close.dataset.mz = "close";
  close.setAttribute("aria-label", "Close full-screen view");
  close.textContent = "×";
  head.append(title, size, close);
  const body = doc.createElement("div");
  body.className = "mz-body";
  dialog.append(head, body);
  size.addEventListener("click", () =>
    setActual(dialog, !dialog.classList.contains("is-actual")),
  );
  close.addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => {
    body.replaceChildren();
    const opener = openers.get(dialog);
    openers.delete(dialog);
    if (opener?.isConnected) opener.focus({ preventScroll: true });
  });
  doc.body.append(dialog);
  views.set(doc, dialog);
  return dialog;
}

/**
 * Shows `img` full screen, fitted to the screen. Closing the view returns
 * focus to `opener`.
 * @param {HTMLImageElement} img
 * @param {HTMLElement} opener
 */
export function openMermaidZoom(img, opener) {
  const doc = img.ownerDocument;
  const dialog = view(doc);
  const copy = doc.createElement("img");
  copy.alt = img.alt;
  if (img.width && img.height) {
    copy.width = img.width;
    copy.height = img.height;
  }
  copy.src = img.src;
  const title = dialog.querySelector("#mz-title");
  if (title) title.textContent = img.alt;
  dialog.querySelector(".mz-body")?.replaceChildren(copy);
  setActual(dialog, false);
  openers.set(dialog, opener);
  if (!dialog.open) dialog.showModal();
  /** @type {HTMLElement|null} */ (
    dialog.querySelector('[data-mz="close"]')
  )?.focus();
}

/**
 * Closes the full-screen view when it shows one of `sources`, for example
 * because the document view that owns those images went away.
 * @param {Document} doc @param {Iterable<string>} sources
 */
export function closeMermaidZoom(doc, sources) {
  const dialog = views.get(doc);
  if (!dialog?.open) return;
  const shown = dialog.querySelector(".mz-body img")?.getAttribute("src");
  if (shown && new Set(sources).has(shown)) dialog.close();
}
