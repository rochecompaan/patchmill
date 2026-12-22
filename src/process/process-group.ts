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
    // We only signal groups we spawned, so EPERM means the group is exiting:
    // macOS reports EPERM while its members are zombies awaiting reaping.
    if (code === "ESRCH" || code === "EPERM") return false;
    throw error;
  }
}
