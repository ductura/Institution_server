/**
 * Evidence objects one process reads from storage at once (IP-17). Twice the
 * read-ahead of one chain (`EVIDENCE_READ_AHEAD`), so a chain read alone keeps
 * its pace and a second one never finds every place taken. An object holds at
 * most 2 MiB, so at most 128 MiB of reads are in flight.
 */
export const PROCESS_EVIDENCE_READS = 64;

/** Runs a read once the process has a free place for it. */
export type ReadGate = <T>(work: string, read: () => Promise<T>) => Promise<T>;

/**
 * At most `limit` reads at once, shared fairly between works: a free place
 * goes to the waiting work with the fewest reads in flight, and among equals
 * to the one that has gone longest without one, counted from its first request
 * if it had none. A long work therefore cannot hold back the
 * others. Within a work the order is the order of asking.
 *
 * `read` is not called before its place is free, so whatever time limit it
 * sets itself starts then: waiting spends none of it. A place is given back
 * when the read ends, however it ends.
 */
export function readGate(limit: number): ReadGate {
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new RangeError("a read gate needs at least one place");
  }
  // Works that wait or read, in the order they were last served or came.
  const works = new Map<string, { active: number; waiting: (() => void)[] }>();
  let active = 0;

  const serve = (): void => {
    while (active < limit) {
      let next: { key: string; active: number } | null = null;
      for (const [key, work] of works) {
        if (work.waiting.length > 0 && (next === null || work.active < next.active)) {
          next = { key, active: work.active };
        }
      }
      if (next === null) return;
      const work = works.get(next.key)!;
      works.delete(next.key);
      works.set(next.key, work);
      work.active++;
      active++;
      work.waiting.shift()!();
    }
  };

  return async (key, read) => {
    const work = works.get(key) ?? { active: 0, waiting: [] };
    works.set(key, work);
    await new Promise<void>((resolve) => {
      work.waiting.push(resolve);
      serve();
    });
    try {
      return await read();
    } finally {
      work.active--;
      active--;
      if (work.active === 0 && work.waiting.length === 0) works.delete(key);
      serve();
    }
  };
}

/** The one gate of this process: every routed store uses it unless given another. */
export const processReadGate: ReadGate = readGate(PROCESS_EVIDENCE_READS);
