// LEKTA-INACICA-ISPISA (DAN-1684): the worker's nightly count of the submissions recorded without a
// known print version in [from, to), over app.worker_unknown_print_versions (20261227760000).
import type { Pool } from "pg";

const COUNT_SQL =
  "SELECT app.worker_unknown_print_versions($1::timestamptz, $2::timestamptz)::integer AS count";

export type UnknownPrintVersionsCount = (from: Date, to: Date) => Promise<number>;

export function createUnknownPrintVersionsCount(
  db: Pick<Pool, "query">,
): UnknownPrintVersionsCount {
  return async (from, to) => {
    const { rows } = await db.query<{ count: unknown }>(COUNT_SQL, [
      from.toISOString(),
      to.toISOString(),
    ]);
    const count = rows[0]?.count;
    if (typeof count !== "number") throw new Error("unknown print versions: no count");
    return count;
  };
}
