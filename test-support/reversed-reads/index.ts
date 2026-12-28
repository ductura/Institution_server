/**
 * Wraps a storage read so that reads in flight together end in reverse: the one
 * asked for last ends first (IP-17). `ended` lists the keys in the order they
 * ended, `peak` is the largest number in flight.
 */
export function reversedReads<TInput, TResult>(
  read: (input: TInput) => Promise<TResult>,
  keyOf: (input: TInput) => string,
) {
  const waiting: { key: string; release: () => Promise<void> }[] = [];
  const seen = { ended: [] as string[], peak: 0 };

  async function flush(): Promise<void> {
    seen.peak = Math.max(seen.peak, waiting.length);
    for (const { key, release } of waiting.splice(0).reverse()) {
      await release();
      seen.ended.push(key);
    }
  }

  return {
    seen,
    read: (input: TInput): Promise<TResult> =>
      new Promise((resolve, reject) => {
        if (waiting.length === 0) setImmediate(() => void flush());
        waiting.push({
          key: keyOf(input),
          release: () => read(input).then(resolve, reject),
        });
      }),
  };
}
