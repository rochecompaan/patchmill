import { backoffDelay, type BackoffDelay } from "./backoff.ts";

export type AssignmentSchedule = {
  /** True when the assignment has no next-check time, or it has passed. */
  due(id: string): boolean;
  /** Adds one to the assignment's streak and sets its next-check time. */
  later(id: string): number;
  /** Clears the streak and the next-check time, after progress. */
  reset(id: string): void;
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
  };
}
