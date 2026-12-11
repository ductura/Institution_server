import type { WithActor } from "../index.ts";

// One call of the definer RPC (db/main/migrations/20261222100000_institution_usage.sql).
// The answer is a jsonb object of totals of one institution, or NULL for an
// unknown slug. The reader passes it on unchanged; server/metrics checks its
// shape before it reaches the wire.
const SQL = `SELECT app.institution_usage($1::text, $2::date) AS usage`;

export type InstitutionUsageReadResult =
  | { readonly status: "unauthenticated" }
  | { readonly status: "invalid_month" }
  | { readonly status: "not_found" }
  | { readonly status: "ok"; readonly usage: unknown };

const codeOf = (error: unknown): unknown =>
  typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;

/**
 * Reads the usage of the institution `slug` for the month starting on
 * `monthStart` (YYYY-MM-01), or for the database's current month with null.
 */
export function createInstitutionUsageReader(withActor: WithActor) {
  return async (
    token: string,
    slug: string,
    monthStart: string | null,
  ): Promise<InstitutionUsageReadResult> => {
    let rows: readonly Record<string, unknown>[];
    try {
      ({ rows } = await withActor(token, (tx) =>
        tx.query<Record<string, unknown>>(SQL, [slug, monthStart]),
      ));
    } catch (error) {
      const code = codeOf(error);
      if (code === "ZD401") return { status: "unauthenticated" };
      if (code === "ZD422") return { status: "invalid_month" };
      throw error;
    }
    if (rows.length !== 1) throw new Error("institution usage: expected one row");
    const usage = rows[0]!.usage;
    if (usage === null) return { status: "not_found" };
    return { status: "ok", usage };
  };
}
