/**
 * Evidence objects read from storage at once for one chain (IP-17). An object
 * holds at most 2 MiB, so one chain has at most 64 MiB of reads in flight.
 */
export const EVIDENCE_READ_AHEAD = 32;

/**
 * Reads `from <= index < to` a few at a time, ahead of the one the caller is at.
 *
 * The caller takes the results one by one in ascending order from `from`, so it
 * sees what it would see reading one by one: the first failure in that order is
 * the one it acts on, whichever read ended first. A read starts only from a
 * take, so a caller that stops starts no other; the at most `limit - 1` reads
 * already started end unseen.
 *
 * With `firstAlone` the others wait until the first result is taken: a storage
 * that does not answer is asked once, not `limit` times.
 */
export function orderedReads<T>(options: {
  from?: number;
  to: number;
  limit?: number;
  firstAlone?: boolean;
  read: (index: number) => Promise<T>;
}): (index: number) => Promise<T> {
  const { from = 0, to, limit = EVIDENCE_READ_AHEAD, firstAlone = true, read } = options;
  const reads = new Map<number, Promise<T>>();
  // An async function, so a read that throws at once is a rejection too.
  const start = async (index: number): Promise<T> => read(index);
  let started = from;
  return (index) => {
    const ahead = firstAlone && index === from ? 1 : limit;
    while (started < to && started < index + ahead) {
      const pending = start(started);
      // A read that is never taken rejects unseen.
      pending.catch(() => undefined);
      reads.set(started, pending);
      started++;
    }
    const pending = reads.get(index);
    if (pending === undefined) return Promise.reject(new RangeError("read taken out of order"));
    reads.delete(index);
    return pending;
  };
}
