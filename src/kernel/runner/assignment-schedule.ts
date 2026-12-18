import { backoffDelay, type BackoffDelay } from "./backoff.ts";

export type AssignmentSchedule = {
  /** True when the assignment has no next-check time, or it has passed. */
  due(id: string): boolean;
  /** Adds one to the assignment's streak and sets its next-check time. */
  later(id: string): number;
  /** Clears the streak and the next-check time, after progress. */
  reset(id: string): void;
  /**
   * Reconciles with the active assignments of a list. A status change
   * resets the wait; an assignment that is no longer active is forgotten.
   */
  observe(rows: { id: string; status: string }[]): void;
};

/**
 * The next-check time of each assignment, kept in memory. Each assignment
 * has its own streak, so one waiting assignment never delays another.
 */
export function assignmentSchedule(input: {
  delay: BackoffDelay;
  now: () => Date;
  random: () => number;
}): AssignmentSchedule {
  const entries = new Map<string, { streak: number; dueAt: number }>();
  const statuses = new Map<string, string>();
  return {
    due(id) {
      const entry = entries.get(id);
      return !entry || input.now().getTime() >= entry.dueAt;
    },
    later(id) {
      const streak = (entries.get(id)?.streak ?? 0) + 1;
      const ms = backoffDelay(input.delay, streak, input.random());
      entries.set(id, { streak, dueAt: input.now().getTime() + ms });
      return ms;
    },
    reset(id) {
      entries.delete(id);
    },
    observe(rows) {
      const active = new Map(rows.map((row) => [row.id, row.status]));
      for (const id of [...entries.keys(), ...statuses.keys()])
        if (!active.has(id)) {
          entries.delete(id);
          statuses.delete(id);
        }
      for (const [id, status] of active) {
        const seen = statuses.get(id);
        if (seen !== undefined && seen !== status) entries.delete(id);
        statuses.set(id, status);
      }
    },
  };
}
