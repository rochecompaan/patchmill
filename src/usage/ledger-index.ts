import type { EventLedger, LedgerEvent } from "../ledger/types.ts";

const FAULT_PREFIX = "usage-fault:";
const ASYNC_FILE = /^async\/(.+)\/(completion|file)$/u;

const ROWS_FILE = /^async\/(.+)\/rows$/u;
const NONE: ReadonlySet<string> = new Set();

export type AsyncFormName = "completion" | "file";

/** `usage-fault:<base>:<n>`. */
export function faultKey(base: string, occurrence: number): string {
  return `${FAULT_PREFIX}${base}:${occurrence}`;
}

export function clearingKey(key: string): string {
  return `usage-fault-cleared:${key}`;
}

function baseOf(key: string): string | undefined {
  if (!key.startsWith(FAULT_PREFIX)) return undefined;
  const end = key.lastIndexOf(":");
  return end > FAULT_PREFIX.length
    ? key.slice(FAULT_PREFIX.length, end)
    : undefined;
}

function addTo(
  map: Map<string, Set<string>>,
  key: string,
  value: string,
): void {
  const values = map.get(key) ?? new Set<string>();
  values.add(value);
  map.set(key, values);
}

/**
 * What the recorder needs from the ledger: the usage faults and their
 * clearings, and the async form that each launch already holds. It reads the
 * whole ledger once, then only newer events.
 */
export class LedgerIndex {
  readonly #ledger: EventLedger;
  #position = 0;
  /** Fault key → source and base. */
  readonly #faults = new Map<string, { source: string; base: string }>();
  readonly #cleared = new Set<string>();
  /** `<source>\n<asyncId>` → the form of its recorded facts. */
  readonly #held = new Map<string, AsyncFormName>();
  /** asyncId → the sources that recorded its usage. */
  readonly #holders = new Map<string, Set<string>>();
  /** Child run ID → the sources that recorded its child usage rows. */
  readonly #rowHolders = new Map<string, Set<string>>();
  /** The keys of the usage facts, by source. */
  readonly #keys = new Map<string, Set<string>>();

  constructor(ledger: EventLedger) {
    this.#ledger = ledger;
  }

  /** Reads the events after the last read position, page by page. */
  async refresh(): Promise<void> {
    const limit = 500;
    for (;;) {
      const page = await this.#ledger.readAfter(this.#position, { limit });
      for (const event of page) this.#add(event);
      if (page.length > 0) this.#position = page.at(-1)!.position;
      if (page.length < limit) return;
    }
  }

  #add(event: LedgerEvent): void {
    if (event.type === "usage.faulted") {
      const base = baseOf(event.idempotencyKey);
      if (base !== undefined)
        this.#faults.set(event.idempotencyKey, {
          source: event.payload.source,
          base,
        });
    } else if (event.type === "usage.fault-cleared") {
      this.#cleared.add(event.payload.faultKey);
    } else if (event.type === "usage.recorded") {
      const { source, file } = event.payload;
      addTo(this.#keys, source, event.idempotencyKey);
      const child = ROWS_FILE.exec(file)?.[1];
      if (child) addTo(this.#rowHolders, child, source);
      const match = ASYNC_FILE.exec(file);
      if (match) {
        this.#held.set(`${source}\n${match[1]}`, match[2] as AsyncFormName);
        addTo(this.#holders, match[1]!, source);
      }
    }
  }

  /** The open faults of a source: base → fault key. */
  openFaults(source: string): Map<string, string> {
    const open = new Map<string, string>();
    for (const [key, fault] of this.#faults)
      if (fault.source === source && !this.#cleared.has(key))
        open.set(fault.base, key);
    return open;
  }

  /** The occurrence of the next fault with this base. */
  nextOccurrence(base: string): number {
    let cleared = 0;
    for (const [key, fault] of this.#faults)
      if (fault.base === base && this.#cleared.has(key)) cleared += 1;
    return cleared + 1;
  }

  heldForm(source: string, asyncId: string): AsyncFormName | undefined {
    return this.#held.get(`${source}\n${asyncId}`);
  }

  /** True when the source recorded a usage fact with this key. */
  holds(source: string, key: string): boolean {
    return this.#keys.get(source)?.has(key) ?? false;
  }

  /** The sources that recorded the child usage rows of a child run. */
  rowHolders(runId: string): ReadonlySet<string> {
    return this.#rowHolders.get(runId) ?? NONE;
  }

  /** True when a source other than `source` recorded the async run's usage. */
  heldElsewhere(source: string, asyncId: string): boolean {
    return [...(this.#holders.get(asyncId) ?? [])].some(
      (holder) => holder !== source,
    );
  }
}
