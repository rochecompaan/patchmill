import assert from "node:assert/strict";
import { test } from "node:test";
import { createNotifier } from "../../web/notifications.js";
import type { RunWait } from "./api-types.ts";

function makeWait(overrides: Partial<RunWait> = {}): RunWait {
  return {
    id: "run-1:question:1",
    kind: "question",
    reason: "Question",
    startedAt: "2026-12-14T10:00:00Z",
    terminalOnly: false,
    ...overrides,
  };
}

test("notifier never requests permission on init and only requests on explicit action", async () => {
  let requests = 0;
  class FakeNotification {
    static permission: NotificationPermission = "default";
    static async requestPermission(): Promise<NotificationPermission> {
      requests++;
      FakeNotification.permission = "granted";
      return "granted";
    }
    onclick: (() => void) | null = null;
    closed = false;
    title: string;
    options?: NotificationOptions;
    constructor(title: string, options?: NotificationOptions) {
      this.title = title;
      this.options = options;
    }
    close() {
      this.closed = true;
    }
  }

  const notifier = createNotifier({
    notificationApi: FakeNotification as unknown as typeof Notification,
  });
  assert.equal(requests, 0);
  assert.equal(notifier.permission(), "default");
  // Does not notify while permission is still default.
  assert.equal(
    notifier.notify({ issue: 523, title: "Notify", wait: makeWait() }),
    null,
  );

  const granted = await notifier.requestPermission();
  assert.equal(requests, 1);
  assert.equal(granted, "granted");
  assert.equal(notifier.permission(), "granted");
});

test("notifier formats title, body, terminal note, tag, and click navigation", () => {
  const created: {
    title: string;
    options?: NotificationOptions;
    onclick: (() => void) | null;
    closed: boolean;
  }[] = [];
  class FakeNotification {
    static permission: NotificationPermission = "granted";
    static async requestPermission(): Promise<NotificationPermission> {
      return "granted";
    }
    onclick: (() => void) | null = null;
    closed = false;
    title: string;
    options?: NotificationOptions;
    constructor(title: string, options?: NotificationOptions) {
      this.title = title;
      this.options = options;
      created.push(this);
    }
    close() {
      this.closed = true;
    }
  }

  let focused = 0;
  let navigated = "";
  const notifier = createNotifier({
    notificationApi: FakeNotification as unknown as typeof Notification,
    focus: () => {
      focused++;
    },
    navigate: (hash) => {
      navigated = hash;
    },
  });

  notifier.notify({
    issue: 523,
    title: "Notify maintainer",
    wait: makeWait({
      id: "run-9:dialog:2",
      kind: "dialog",
      reason: "Answer dialog",
      terminalOnly: true,
    }),
  });

  assert.equal(created.length, 1);
  assert.equal(created[0]!.title, "#523 · Answer dialog");
  assert.equal(
    created[0]!.options?.body,
    "Notify maintainer — Answer in the terminal console.",
  );
  assert.equal(created[0]!.options?.tag, "issue-523-wait-run-9:dialog:2");

  created[0]!.onclick?.();
  assert.equal(focused, 1);
  assert.equal(navigated, "#/issue/523");
  assert.equal(created[0]!.closed, true);
});

test("notifier degrades safely when Notification is unsupported or throws", async () => {
  const unsupported = createNotifier({ notificationApi: null });
  assert.equal(unsupported.permission(), "unsupported");
  assert.equal(await unsupported.requestPermission(), "unsupported");
  assert.equal(
    unsupported.notify({ issue: 1, title: "Test", wait: makeWait() }),
    null,
  );

  class ThrowingNotification {
    static permission: NotificationPermission = "granted";
    static async requestPermission(): Promise<NotificationPermission> {
      throw new Error("blocked");
    }
    constructor() {
      throw new Error("Illegal constructor");
    }
  }

  const throwing = createNotifier({
    notificationApi: ThrowingNotification as unknown as typeof Notification,
  });
  assert.equal(
    throwing.notify({ issue: 2, title: "Test", wait: makeWait() }),
    null,
  );
  assert.equal(await throwing.requestPermission(), "granted");
});
