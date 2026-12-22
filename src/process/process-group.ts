/**
 * Send `signal` to the process group that `pid` leads. Signal 0 only checks
 * that the group exists. Returns false when the group is gone.
 */
export function signalGroup(pid: number, signal: NodeJS.Signals | 0): boolean {
  try {
    process.kill(-pid, signal);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // macOS reports EPERM while a group's members are zombies awaiting
    // reaping, so EPERM counts as gone. Known limit: on every platform, a
    // group we may not signal, such as a descendant group whose processes
    // changed user, is also reported as gone instead of as an error.
    if (code === "ESRCH" || code === "EPERM") return false;
    throw error;
  }
}
