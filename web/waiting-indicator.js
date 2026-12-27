import { el, elapsed } from "./dom.js";
/** @typedef {import('../src/web/api-types.ts').WaitingIssue} WaitingIssue */
/** @typedef {import('./notifications.js').NotificationState} NotificationState */

/**
 * Format how long ago a wait started.
 * @param {string} since
 * @param {number} nowMs
 */
function formatWaitAge(since, nowMs) {
  const started = Date.parse(since);
  if (!Number.isFinite(started)) return "";
  const seconds = Math.max(0, Math.floor((nowMs - started) / 1000));
  return `${elapsed(seconds)} ago`;
}

/**
 * Sort waiting issues oldest first, breaking ties by issue number.
 * @param {readonly WaitingIssue[]} issues
 * @returns {WaitingIssue[]}
 */
function sortOldestFirst(issues) {
  return [...issues].sort((a, b) => {
    const diff = Date.parse(a.since) - Date.parse(b.since);
    if (Number.isFinite(diff) && diff !== 0) return diff;
    return a.issue - b.issue;
  });
}

/**
 * Mount the top-bar waiting indicator and notification controls.
 * @param {HTMLElement} root
 * @param {{doc?:Document,now?:()=>number,permission:()=>NotificationState,onRequestPermission:()=>void|Promise<void>,onSelect?:(issue:number)=>void}} options
 */
export function mountWaitingIndicator(root, options) {
  const doc = options.doc ?? root.ownerDocument ?? document;
  const now = options.now ?? (() => Date.now());
  /** @type {WaitingIssue[]} */ let issues = [];
  let open = false;
  let lastCount = 0;
  let pointerDismissing = false;
  /** @type {HTMLButtonElement|null} */ let triggerEl = null;
  /** @type {HTMLElement|null} */ let menuEl = null;
  /** @type {HTMLElement|null} */ let listEl = null;
  /** @type {Map<number, HTMLElement>} */ const ageEls = new Map();
  /** @type {ReturnType<typeof setInterval>|null} */ let ageTimer = null;

  const statusNode = el(doc, "p", "visually-hidden");
  statusNode.setAttribute("role", "status");
  const controlsHost = el(doc, "div", "wait-controls");
  root.replaceChildren(statusNode, controlsHost);

  function stopAgeTimer() {
    if (ageTimer !== null) {
      clearInterval(ageTimer);
      ageTimer = null;
    }
  }

  function startAgeTimer() {
    stopAgeTimer();
    ageTimer = setInterval(refreshAges, 1000);
  }

  function refreshAges() {
    const nowMs = now();
    for (const item of issues) {
      const node = ageEls.get(item.issue);
      if (node) node.textContent = formatWaitAge(item.since, nowMs);
    }
  }

  /** @param {boolean} next @param {boolean} [refocus] */
  function setOpen(next, refocus = false) {
    if (open === next) return;
    open = next;
    if (open) {
      refreshAges();
      startAgeTimer();
    } else {
      stopAgeTimer();
    }
    if (triggerEl) triggerEl.setAttribute("aria-expanded", String(open));
    if (menuEl) menuEl.hidden = !open;
    if (!open && refocus) triggerEl?.focus();
  }

  /** @param {KeyboardEvent} event */
  function onKeydown(event) {
    pointerDismissing = false;
    if (open && event.key === "Escape") setOpen(false, true);
  }

  /** @param {Event} event */
  function onPointerDown(event) {
    if (!open) {
      pointerDismissing = false;
      return;
    }
    const target = event.target;
    pointerDismissing = !(
      target &&
      typeof root.contains === "function" &&
      root.contains(/** @type {Node} */ (target))
    );
  }

  /** @param {MouseEvent} event */
  function onDocumentClick(event) {
    const wasPointerDismiss = pointerDismissing;
    pointerDismissing = false;
    if (!open) return;
    const target = event.target;
    if (
      target &&
      typeof root.contains === "function" &&
      root.contains(/** @type {Node} */ (target))
    )
      return;
    if (wasPointerDismiss || open) setOpen(false, true);
  }

  /** @param {FocusEvent} event */
  function onFocusIn(event) {
    if (!open || pointerDismissing) return;
    const target = event.target;
    if (
      target &&
      typeof root.contains === "function" &&
      root.contains(/** @type {Node} */ (target))
    )
      return;
    setOpen(false);
  }

  doc.addEventListener("keydown", onKeydown);
  doc.addEventListener("pointerdown", onPointerDown, true);
  doc.addEventListener("click", onDocumentClick);
  doc.addEventListener("focusin", onFocusIn);

  function scrollContainer() {
    if (menuEl && menuEl.scrollHeight > menuEl.clientHeight) return menuEl;
    return listEl ?? menuEl;
  }

  /** @param {HTMLElement} node */
  function isVisibleInContainer(node) {
    const container = scrollContainer();
    if (
      !open ||
      !container ||
      typeof node.getBoundingClientRect !== "function" ||
      typeof container.getBoundingClientRect !== "function"
    )
      return false;
    const r = node.getBoundingClientRect();
    const cr = container.getBoundingClientRect();
    return r.bottom > cr.top && r.top < cr.bottom;
  }

  /** @returns {{kind:'item',issue:string,visible:boolean}|{kind:'enable',visible:boolean}|{kind:'trigger'}|null} */
  function captureFocus() {
    const active = /** @type {HTMLElement|null} */ (doc.activeElement ?? null);
    if (!active || !root.contains(active)) return null;
    const issue = active.getAttribute?.("data-wait-issue");
    if (issue)
      return { kind: "item", issue, visible: isVisibleInContainer(active) };
    if (active.getAttribute?.("data-action") === "enable-notifications")
      return { kind: "enable", visible: isVisibleInContainer(active) };
    if (active === triggerEl) return { kind: "trigger" };
    return null;
  }

  function render() {
    const savedFocus = captureFocus();
    const savedMenuScrollTop = open && menuEl ? menuEl.scrollTop : 0;
    const savedListScrollTop = open && listEl ? listEl.scrollTop : 0;
    triggerEl = null;
    menuEl = null;
    listEl = null;
    ageEls.clear();
    /** @type {Map<string, HTMLElement>} */ const itemLinks = new Map();
    /** @type {HTMLButtonElement|null} */ let enableEl = null;

    const perm = options.permission();
    /** @type {Node[]} */ const children = [];

    if (issues.length === 0) {
      open = false;
      stopAgeTimer();
      if (perm === "default") {
        const button = /** @type {HTMLButtonElement} */ (
          el(doc, "button", "btn-mini wait-notify-btn")
        );
        // A very narrow top bar has room only for the last word.
        button.append(
          el(doc, "span", "wait-notify-more", "Turn on "),
          el(doc, "span", "", "notifications"),
        );
        button.setAttribute("aria-label", "Turn on notifications");
        button.type = "button";
        button.setAttribute("data-action", "enable-notifications");
        button.addEventListener("click", () => {
          void options.onRequestPermission();
        });
        enableEl = button;
        children.push(button);
      }
      controlsHost.replaceChildren(...children);
      if (savedFocus) {
        if (enableEl) {
          enableEl.focus();
        } else {
          const fallback = /** @type {HTMLElement|null} */ (
            doc.getElementById?.("theme-switch") ??
              doc.querySelector?.(".topbar button, .topbar a") ??
              null
          );
          fallback?.focus();
        }
      }
      return;
    }

    const wrap = el(doc, "div", "wait-wrap");
    const chip = /** @type {HTMLButtonElement} */ (
      el(doc, "button", "wait-chip")
    );
    chip.type = "button";
    chip.setAttribute("aria-haspopup", "dialog");
    chip.setAttribute("aria-controls", "waiting-menu");
    chip.setAttribute("aria-expanded", String(open));
    const dot = el(doc, "i", "dot dot-wait");
    dot.setAttribute("aria-hidden", "true");
    chip.append(dot, el(doc, "span", "", `${issues.length} waiting`));
    chip.addEventListener("click", () => setOpen(!open));
    triggerEl = chip;

    const menu = el(doc, "div", "wait-menu");
    menu.id = "waiting-menu";
    menu.setAttribute("role", "dialog");
    menu.setAttribute("aria-label", "Waiting issues");
    menu.hidden = !open;
    menuEl = menu;

    const head = el(doc, "div", "wait-menu-head");
    head.append(
      el(doc, "span", "", "Waiting for you"),
      el(doc, "span", "", "oldest first"),
    );
    menu.append(head);

    const list = el(doc, "ul", "wait-list");
    listEl = list;
    const nowMs = now();
    for (const item of issues) {
      const li = el(doc, "li");
      const link = /** @type {HTMLAnchorElement} */ (el(doc, "a", "wait-item"));
      link.href = `#/issue/${item.issue}`;
      link.setAttribute("data-wait-issue", String(item.issue));
      const top = el(doc, "div", "wait-item-top");
      const age = el(doc, "span", "", formatWaitAge(item.since, nowMs));
      ageEls.set(item.issue, age);
      top.append(el(doc, "span", "", `#${item.issue}`), age);
      const title = el(
        doc,
        "div",
        "wait-item-title",
        item.title ?? `Issue #${item.issue}`,
      );
      const meta = el(doc, "div", "wait-item-meta");
      meta.append(el(doc, "span", "", item.wait.reason));
      if (item.wait.terminalOnly)
        meta.append(el(doc, "span", "mk mk-term", "Terminal"));
      link.append(top, title, meta);
      link.addEventListener("click", (event) => {
        if (
          event.defaultPrevented ||
          (typeof event.button === "number" && event.button !== 0) ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        )
          return;
        const sameRoute =
          typeof globalThis.location?.hash === "string" &&
          globalThis.location.hash === `#/issue/${item.issue}`;
        setOpen(false, sameRoute);
        options.onSelect?.(item.issue);
      });
      itemLinks.set(String(item.issue), link);
      li.append(link);
      list.append(li);
    }
    menu.append(list);

    if (perm !== "unsupported") {
      const foot = el(doc, "div", "wait-menu-foot");
      if (perm === "default") {
        foot.append(el(doc, "span", "", "Desktop alerts"));
        const enable = /** @type {HTMLButtonElement} */ (
          el(doc, "button", "btn-mini", "Turn on notifications")
        );
        enable.type = "button";
        enable.setAttribute("data-action", "enable-notifications");
        enable.addEventListener("click", () => {
          void options.onRequestPermission();
        });
        enableEl = enable;
        foot.append(enable);
      } else if (perm === "granted") {
        foot.append(el(doc, "span", "", "Notifications on"));
      } else {
        foot.append(el(doc, "span", "", "Notifications blocked in browser"));
      }
      menu.append(foot);
    }

    wrap.append(chip, menu);
    children.push(wrap);
    controlsHost.replaceChildren(...children);

    /** @type {HTMLElement|null} */ let focusTarget = null;
    if (savedFocus) {
      focusTarget =
        savedFocus.kind === "item"
          ? open
            ? (itemLinks.get(savedFocus.issue) ?? triggerEl)
            : triggerEl
          : savedFocus.kind === "enable"
            ? open && enableEl
              ? enableEl
              : triggerEl
            : triggerEl;
      focusTarget?.focus({ preventScroll: true });
    }
    if (open) {
      if (menuEl) menuEl.scrollTop = savedMenuScrollTop;
      if (listEl) listEl.scrollTop = savedListScrollTop;
      const container = scrollContainer();
      if (
        (savedFocus?.kind === "item" || savedFocus?.kind === "enable") &&
        savedFocus.visible &&
        focusTarget &&
        focusTarget !== triggerEl &&
        container &&
        typeof focusTarget.getBoundingClientRect === "function" &&
        typeof container.getBoundingClientRect === "function"
      ) {
        const tr = focusTarget.getBoundingClientRect();
        const cr = container.getBoundingClientRect();
        if (tr.top < cr.top || tr.bottom > cr.bottom)
          focusTarget.scrollIntoView?.({ block: "nearest" });
      }
    }
  }

  return {
    /** @param {readonly WaitingIssue[]} next */
    update(next) {
      issues = sortOldestFirst(next);
      if (issues.length !== lastCount) {
        statusNode.textContent =
          issues.length === 0
            ? "No issues waiting"
            : issues.length === 1
              ? "1 issue waiting"
              : `${issues.length} issues waiting`;
        lastCount = issues.length;
      }
      render();
    },
    refreshPermission() {
      render();
    },
    dispose() {
      stopAgeTimer();
      doc.removeEventListener("keydown", onKeydown);
      doc.removeEventListener("pointerdown", onPointerDown, true);
      doc.removeEventListener("click", onDocumentClick);
      doc.removeEventListener("focusin", onFocusIn);
    },
  };
}
