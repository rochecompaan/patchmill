/** @typedef {'unsupported'|'default'|'granted'|'denied'} NotificationState */
/** @typedef {import('../src/web/api-types.ts').RunWait} RunWait */
/** @typedef {{issue:number,title:string|null,wait:RunWait}} NotifyPayload */

/**
 * Browser Notification API wrapper. Never requests permission on init;
 * degrades safely when Notification is unavailable or throws.
 * @param {{notificationApi?:typeof Notification|null,focus?:()=>void,navigate?:(hash:string)=>void}} [options]
 */
export function createNotifier(options = {}) {
  const api =
    "notificationApi" in options
      ? options.notificationApi
      : typeof globalThis.Notification === "function"
        ? globalThis.Notification
        : null;
  const focus = options.focus ?? (() => globalThis.window?.focus?.());
  const navigate =
    options.navigate ??
    ((hash) => {
      if (globalThis.location) globalThis.location.hash = hash;
    });

  /** @returns {NotificationState} */
  function permission() {
    if (typeof api !== "function") return "unsupported";
    try {
      const value = api.permission;
      if (value === "default" || value === "granted" || value === "denied")
        return value;
      return "unsupported";
    } catch {
      return "unsupported";
    }
  }

  /** @returns {Promise<NotificationState>} */
  async function requestPermission() {
    if (
      typeof api !== "function" ||
      typeof api.requestPermission !== "function"
    )
      return "unsupported";
    try {
      const value = await api.requestPermission();
      if (value === "default" || value === "granted" || value === "denied")
        return value;
      return permission();
    } catch {
      return permission();
    }
  }

  /** @param {NotifyPayload} event */
  function notify(event) {
    if (permission() !== "granted" || typeof api !== "function") return null;
    const title = `#${event.issue} · ${event.wait.reason}`;
    const body = [
      event.title,
      event.wait.terminalOnly ? "Answer in the terminal console." : null,
    ]
      .filter(Boolean)
      .join(" — ");
    const tag = `issue-${event.issue}-wait-${event.wait.id}`;
    try {
      const notification = new api(title, { body, tag });
      notification.onclick = () => {
        focus();
        navigate(`#/issue/${event.issue}`);
        try {
          notification.close();
        } catch {
          /* Closing a dismissed notification is harmless. */
        }
      };
      return notification;
    } catch {
      return null;
    }
  }

  return { permission, requestPermission, notify };
}
