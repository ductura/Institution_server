// ARH-S5g (Ductus#2077 c.7929043084): the stored network.rate_limit_* values
// for the rate limiter (server/http/rate-limit), which runs before any session
// is known. One statement without a session: settings.rate_limits() gives the
// global network_security rows of the seven keys. The values are handed over as
// stored; the limiter judges them, and any failure here rejects.
const READ_SQL = "SELECT key, value FROM settings.rate_limits()";

/** The stored values by key; a key that is not stored is absent. */
export type RateLimitSettingsReader = () => Promise<ReadonlyMap<string, unknown>>;

type Query = (text: string) => Promise<{ readonly rows: readonly unknown[] }>;

/** The reader over a query on the main database; it keeps nothing between calls. */
export function createRateLimitSettingsReader(query: Query): RateLimitSettingsReader {
  return async () => {
    const { rows } = await query(READ_SQL);
    const values = new Map<string, unknown>();
    for (const row of rows) {
      const { key, value } = row as { readonly key: unknown; readonly value: unknown };
      if (typeof key !== "string" || values.has(key)) {
        throw new Error("rate limit settings: malformed rows");
      }
      values.set(key, value);
    }
    return values;
  };
}
