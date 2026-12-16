import type { PresencePerson } from "./api-types.ts";

/** How long a typing flag lasts after the last typing signal. */
export const TYPING_MS = 6000;
/** Bounded grace window for a newly connected stream's initial attendance POST. */
export const ATTENDANCE_GRACE_MS = 2000;
/** Opaque client/connection identifier token format. */
export const CLIENT_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

export type PresenceClock = {
  after(ms: number, fn: () => void): () => void;
};
export type PresenceSend = (people: readonly PresencePerson[]) => void;
export type PresenceJoinOptions = {
  readonly clientId?: string;
  readonly connectionId?: string;
};

/**
 * Presence, typing, and per-stream attendance for every issue in one
 * `patchmill serve` process. Kept in memory only.
 */
export type Presence = {
  /**
   * Add one open stream. `name: null` watches but is not listed. `send` gets
   * the current list at once, then each change. The returned leave function
   * is idempotent.
   */
  join(
    issue: number,
    name: string | null,
    send: PresenceSend,
    options?: PresenceJoinOptions,
  ): () => void;
  /** Set or clear a typing flag. False when no open stream has this name. */
  typing(issue: number, name: string, typing: boolean): boolean;
  /** Update attendance for one open `(clientId, connectionId)` stream. */
  setAttending(
    issue: number,
    clientId: string,
    connectionId: string,
    attending: boolean,
    seq?: number,
  ): boolean;
  /** True when at least one open stream on `issue` is visible and focused. */
  isAttending(issue: number): boolean;
  /** True when an open stream on `issue` is still within its initial grace window. */
  hasPendingAttendance(issue: number): boolean;
  /** Optional listener notified when attendance or grace state changes. */
  onAttendance?(listener: (issue: number) => void): () => void;
};

type StreamAttendance = {
  readonly clientId: string;
  readonly connectionId: string;
  attending: boolean;
  lastSeq: number;
  pendingGrace: boolean;
  cancelGrace?: () => void;
};

type IssueState = {
  readonly streams: Set<PresenceSend>;
  /** Open streams per name, in the order of the first join. */
  readonly names: Map<string, number>;
  /** Cancel functions of the typing timers, per typing name. */
  readonly typing: Map<string, () => void>;
  /** Open streams with client attendance, keyed by server-issued connectionId. */
  readonly attendance: Map<string, StreamAttendance>;
  version: number;
};

export function createPresence(input: {
  clock: PresenceClock;
  typingMs?: number;
  attendanceGraceMs?: number;
}): Presence {
  const typingMs = input.typingMs ?? TYPING_MS;
  const attendanceGraceMs = input.attendanceGraceMs ?? ATTENDANCE_GRACE_MS;
  const issues = new Map<number, IssueState>();
  const attendanceListeners = new Set<(issue: number) => void>();

  const notifyAttendance = (issue: number) => {
    for (const listener of [...attendanceListeners]) {
      try {
        listener(issue);
      } catch {
        /* Listener errors must not break presence state. */
      }
    }
  };

  const list = (state: IssueState): PresencePerson[] =>
    [...state.names.keys()].map((name) => ({
      name,
      typing: state.typing.has(name),
    }));
  const deliver = (send: PresenceSend, people: readonly PresencePerson[]) => {
    try {
      send(people);
    } catch {
      // A failing stream must not stop the others; its cleanup leaves.
    }
  };
  const broadcast = (state: IssueState) => {
    const version = ++state.version;
    const people = list(state);
    for (const send of [...state.streams]) {
      // A send can cause a leave and a newer list; stop sending this one.
      if (state.version !== version) return;
      if (state.streams.has(send)) deliver(send, people);
    }
  };
  const clearTyping = (state: IssueState, name: string) => {
    const cancel = state.typing.get(name);
    if (!cancel) return false;
    cancel();
    state.typing.delete(name);
    return true;
  };

  return {
    join(issue, name, send, options) {
      let state = issues.get(issue);
      if (!state) {
        state = {
          streams: new Set(),
          names: new Map(),
          typing: new Map(),
          attendance: new Map(),
          version: 0,
        };
        issues.set(issue, state);
      }
      const current = state;
      current.streams.add(send);
      let attendanceRecord: StreamAttendance | undefined;
      if (options?.clientId && options?.connectionId) {
        const record: StreamAttendance = {
          clientId: options.clientId,
          connectionId: options.connectionId,
          attending: false,
          lastSeq: -Infinity,
          pendingGrace: true,
        };
        record.cancelGrace = input.clock.after(attendanceGraceMs, () => {
          if (!record.pendingGrace) return;
          record.pendingGrace = false;
          delete record.cancelGrace;
          notifyAttendance(issue);
        });
        current.attendance.set(options.connectionId, record);
        attendanceRecord = record;
      }
      const isNew = name !== null && !current.names.has(name);
      if (name !== null)
        current.names.set(name, (current.names.get(name) ?? 0) + 1);
      if (isNew) broadcast(current);
      else deliver(send, list(current));
      let left = false;
      return () => {
        if (left) return;
        left = true;
        current.streams.delete(send);
        if (attendanceRecord) {
          attendanceRecord.cancelGrace?.();
          delete attendanceRecord.cancelGrace;
          attendanceRecord.pendingGrace = false;
          if (
            current.attendance.get(attendanceRecord.connectionId) ===
            attendanceRecord
          )
            current.attendance.delete(attendanceRecord.connectionId);
          notifyAttendance(issue);
        }
        let changed = false;
        if (name !== null) {
          const count = (current.names.get(name) ?? 1) - 1;
          if (count > 0) current.names.set(name, count);
          else {
            current.names.delete(name);
            clearTyping(current, name);
            changed = true;
          }
        }
        if (!current.streams.size) {
          if (issues.get(issue) === current) issues.delete(issue);
          return;
        }
        if (changed) broadcast(current);
      };
    },
    typing(issue, name, typing) {
      const state = issues.get(issue);
      if (!state?.names.has(name)) return false;
      if (!typing) {
        if (clearTyping(state, name)) broadcast(state);
        return true;
      }
      const wasTyping = clearTyping(state, name);
      state.typing.set(
        name,
        input.clock.after(typingMs, () => {
          state.typing.delete(name);
          broadcast(state);
        }),
      );
      if (!wasTyping) broadcast(state);
      return true;
    },
    setAttending(issue, clientId, connectionId, attending, seq = 0) {
      const state = issues.get(issue);
      const record = state?.attendance.get(connectionId);
      if (!record || record.clientId !== clientId) return false;
      if (record.pendingGrace) {
        record.pendingGrace = false;
        record.cancelGrace?.();
        delete record.cancelGrace;
      }
      if (seq >= record.lastSeq) {
        record.lastSeq = seq;
        record.attending = attending;
      }
      notifyAttendance(issue);
      return true;
    },
    isAttending(issue) {
      const state = issues.get(issue);
      if (!state) return false;
      for (const record of state.attendance.values())
        if (record.attending) return true;
      return false;
    },
    hasPendingAttendance(issue) {
      const state = issues.get(issue);
      if (!state) return false;
      for (const record of state.attendance.values())
        if (record.pendingGrace) return true;
      return false;
    },
    onAttendance(listener) {
      attendanceListeners.add(listener);
      return () => {
        attendanceListeners.delete(listener);
      };
    },
  };
}
