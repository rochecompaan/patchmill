import assert from "node:assert/strict";
import { test } from "node:test";
import { mountWaitingIndicator } from "../../web/waiting-indicator.js";
import type { WaitingIssue } from "./api-types.ts";

class FakeNode {
  textContent = "";
  children: FakeNode[] = [];
  parentNode: FakeNode | null = null;
  attributes = new Map<string, string>();
  listeners = new Map<string, ((event: unknown) => void)[]>();
  hidden = false;
  href = "";
  id = "";
  type = "";
  scrollTop = 0;
  focused = false;
  onFocus?: (node: FakeNode) => void;
  tagName: string;
  className: string;
  constructor(tagName: string, className = "") {
    this.tagName = tagName;
    this.className = className;
  }
  append(...nodes: (FakeNode | string)[]) {
    for (const node of nodes) {
      if (typeof node === "string") {
        this.textContent += node;
      } else {
        node.parentNode = this;
        this.children.push(node);
      }
    }
  }
  replaceChildren(...nodes: (FakeNode | string)[]) {
    this.children = [];
    this.textContent = "";
    this.append(...nodes);
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
    if (name === "hidden") this.hidden = true;
  }
  getAttribute(name: string) {
    return this.attributes.get(name) ?? null;
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
    if (name === "hidden") this.hidden = false;
  }
  addEventListener(type: string, fn: (event: unknown) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  dispatch(type: string, event: Record<string, unknown> = {}) {
    for (const fn of this.listeners.get(type) ?? []) fn(event);
  }
  focus() {
    this.focused = true;
    this.onFocus?.(this);
  }
  contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((child) => child.contains(target));
  }
  queryAll(predicate: (node: FakeNode) => boolean): FakeNode[] {
    const out: FakeNode[] = [];
    if (predicate(this)) out.push(this);
    for (const child of this.children) out.push(...child.queryAll(predicate));
    return out;
  }
  allText(): string {
    return (
      this.textContent + this.children.map((child) => child.allText()).join(" ")
    );
  }
}

function createFakeDom() {
  const docListeners = new Map<string, Set<(event: unknown) => void>>();
  let activeElement: FakeNode | null = null;
  const bind = (node: FakeNode) => {
    node.onFocus = (n) => {
      activeElement = n;
    };
    return node;
  };
  const themeSwitch = bind(new FakeNode("button", "theme-switch"));
  const doc = {
    get activeElement() {
      return activeElement;
    },
    getElementById: (id: string) =>
      id === "theme-switch" ? themeSwitch : null,
    createElement: (tag: string) => bind(new FakeNode(tag)),
    createTextNode: (text: string) => {
      const node = new FakeNode("#text");
      node.textContent = text;
      return node;
    },
    addEventListener: (type: string, fn: (event: unknown) => void) => {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: (event: unknown) => void) => {
      docListeners.get(type)?.delete(fn);
    },
  };
  const root = new FakeNode("div");
  const dispatchDoc = (type: string, event: Record<string, unknown>) => {
    for (const fn of docListeners.get(type) ?? []) fn(event);
  };
  return { doc, root, dispatchDoc };
}

test("waiting indicator renders count, oldest-first list, Terminal tag, and Escape/select closing", () => {
  const { doc, root, dispatchDoc } = createFakeDom();
  let permission: "unsupported" | "default" | "granted" | "denied" = "default";
  let requested = 0;
  let selected: number | null = null;

  let nowMs = Date.parse("2026-12-14T10:10:00Z");
  const indicator = mountWaitingIndicator(root as unknown as HTMLElement, {
    doc: doc as unknown as Document,
    now: () => nowMs,
    permission: () => permission,
    onRequestPermission: () => {
      requested++;
      permission = "granted";
      indicator.refreshPermission();
    },
    onSelect: (issue) => {
      selected = issue;
    },
  });

  // When empty and permission is default, shows quiet Turn on notifications button.
  indicator.update([]);
  const emptyButtons = root.queryAll((n) => n.tagName === "button");
  assert.equal(emptyButtons.length, 1);
  assert.equal(
    emptyButtons[0]!.getAttribute("aria-label"),
    "Turn on notifications",
  );
  // Focusing the quiet button before the first wait arrives moves focus to the visible chip.
  emptyButtons[0]!.focus();

  const newer: WaitingIssue = {
    issue: 530,
    title: "Newer issue",
    since: "2026-12-14T10:08:00Z",
    wait: {
      id: "r1:question:1",
      kind: "question",
      reason: "Question",
      startedAt: "2026-12-14T10:08:00Z",
      terminalOnly: false,
    },
    waits: [
      {
        id: "r1:question:1",
        kind: "question",
        reason: "Question",
        startedAt: "2026-12-14T10:08:00Z",
        terminalOnly: false,
      },
    ],
  };
  const older: WaitingIssue = {
    issue: 523,
    title: "Older terminal dialog",
    since: "2026-12-14T10:02:00Z",
    wait: {
      id: "r2:dialog:1",
      kind: "dialog",
      reason: "Answer dialog",
      startedAt: "2026-12-14T10:02:00Z",
      terminalOnly: true,
    },
    waits: [
      {
        id: "r2:dialog:1",
        kind: "dialog",
        reason: "Answer dialog",
        startedAt: "2026-12-14T10:02:00Z",
        terminalOnly: true,
      },
    ],
  };
  // Pass out of order to verify oldest-first sorting.
  indicator.update([newer, older]);

  const chip = root.queryAll((n) => n.className.includes("wait-chip"))[0]!;
  assert.equal(doc.activeElement, chip);
  assert.match(chip.allText(), /2 waiting/);
  assert.equal(chip.getAttribute("aria-expanded"), "false");
  assert.equal(chip.getAttribute("aria-controls"), "waiting-menu");

  const menu = root.queryAll((n) => n.className.includes("wait-menu"))[0]!;
  assert.equal(menu.id, "waiting-menu");
  assert.equal(menu.hidden, true);

  // Open popover.
  chip.dispatch("click");
  assert.equal(menu.hidden, false);
  assert.equal(chip.getAttribute("aria-expanded"), "true");

  // Items are ordered oldest first, and terminalOnly shows Terminal tag.
  const items = root.queryAll((n) => n.className === "wait-item");
  assert.equal(items.length, 2);
  assert.equal(items[0]!.href, "#/issue/523");
  assert.match(items[0]!.allText(), /Terminal/);
  assert.equal(items[1]!.href, "#/issue/530");
  assert.doesNotMatch(items[1]!.allText(), /Terminal/);

  // Escape closes popover and returns focus to the trigger chip.
  dispatchDoc("keydown", { key: "Escape" });
  assert.equal(menu.hidden, true);
  assert.equal(chip.focused, true);

  // Advance clock by 10 minutes and reopen without new SSE frame: age refreshes.
  nowMs = Date.parse("2026-12-14T10:20:00Z");
  chip.dispatch("click");
  assert.match(
    root.queryAll((n) => n.className === "wait-item")[0]!.allText(),
    /18m/,
  );

  // Live update while an item is focused preserves focus on that item
  // and preserves scrollTop on the open list,
  // and falls back to the trigger when the focused item disappears.
  const listBefore = root.queryAll((n) => n.className === "wait-list")[0]!;
  listBefore.scrollTop = 420;
  const focusedBefore = root.queryAll((n) => n.className === "wait-item")[0]!;
  focusedBefore.focus();
  indicator.update([
    newer,
    {
      ...older,
      wait: { ...older.wait, reason: "Updated reason" },
      waits: [{ ...older.wait, reason: "Updated reason" }],
    },
  ]);
  assert.equal(doc.activeElement?.getAttribute("data-wait-issue"), "523");
  assert.equal(
    root.queryAll((n) => n.className === "wait-list")[0]!.scrollTop,
    420,
  );
  indicator.update([newer]);
  assert.equal(doc.activeElement?.className, "wait-chip");

  // Pointer-clicking a focusable outside control closes popover and restores trigger focus
  // (focusin during pointerdown does not swallow the click dismissal).
  const outsideBtn = new FakeNode("button", "theme-switch");
  dispatchDoc("pointerdown", { target: outsideBtn });
  dispatchDoc("focusin", { target: outsideBtn });
  assert.equal(
    root.queryAll((n) => n.className === "wait-menu")[0]!.hidden,
    false,
  );
  dispatchDoc("click", { target: outsideBtn });
  assert.equal(
    root.queryAll((n) => n.className === "wait-menu")[0]!.hidden,
    true,
  );
  assert.equal(doc.activeElement?.className, "wait-chip");

  // Tabbing focus outside the indicator closes popover without stealing focus back.
  root.queryAll((n) => n.className === "wait-chip")[0]!.dispatch("click");
  const outsideCard = new FakeNode("a", "card-main");
  outsideCard.onFocus = (n) => {
    void n;
  };
  dispatchDoc("focusin", { target: outsideCard });
  assert.equal(
    root.queryAll((n) => n.className === "wait-menu")[0]!.hidden,
    true,
  );

  // Restore both waits, reopen, click Turn on notifications -> button disappears, shows Notifications on.
  indicator.update([newer, older]);
  root.queryAll((n) => n.className === "wait-chip")[0]!.dispatch("click");
  const enableBtn = root.queryAll(
    (n) => n.getAttribute("data-action") === "enable-notifications",
  )[0]!;
  enableBtn.dispatch("click");
  assert.equal(requested, 1);
  assert.equal(
    root.queryAll(
      (n) => n.getAttribute("data-action") === "enable-notifications",
    ).length,
    0,
  );
  assert.match(root.allText(), /Notifications on/);

  // Modified clicks (e.g. Cmd/Ctrl-click to open in a new tab) keep the popover open and skip onSelect.
  const firstItem = root.queryAll((n) => n.className === "wait-item")[0]!;
  firstItem.dispatch("click", { button: 0, ctrlKey: true });
  assert.equal(selected, null);
  assert.equal(
    root.queryAll((n) => n.className === "wait-menu")[0]!.hidden,
    false,
  );
  firstItem.dispatch("click", { button: 0, metaKey: true });
  assert.equal(selected, null);
  assert.equal(
    root.queryAll((n) => n.className === "wait-menu")[0]!.hidden,
    false,
  );

  // Selecting an item closes popover and invokes onSelect.
  firstItem.dispatch("click", { button: 0 });
  assert.equal(selected, 523);
  const menuAfterSelect = root.queryAll((n) => n.className === "wait-menu")[0]!;
  assert.equal(menuAfterSelect.hidden, true);

  // When empty and permission is granted while focused in the indicator,
  // focus falls back to the adjacent stable header control (#theme-switch).
  root.queryAll((n) => n.className === "wait-chip")[0]!.focus();
  indicator.update([]);
  assert.equal(root.queryAll((n) => n.tagName === "button").length, 0);
  assert.equal(doc.activeElement?.className, "theme-switch");

  indicator.dispose();
});
