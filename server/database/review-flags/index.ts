// IDE-F3-SRV-ZASTAVICE-PRAGOVI (Ductus#2074): the facts behind the review flags
// of one work and of its class, read by a teacher of the work. No new right and
// no migration: one withActor transaction over the readers a reader of the work
// already has, all STABLE and writing nothing (no audit.access_log row):
//
//   app.origin_work_access          who the caller is to the work (owner or reader)
//   app.work_origin_composition_v2  the share pasted from an unknown source and
//                                   how many changes the text was recorded in
//   app.input_rhythm_read           the gaps of the recorded rhythm (empty while
//                                   the teacher has switched it off)
//   app.work_origin_threshold_status_v2  the faculty's threshold of pasted_unknown
//   app.assignment_works            the works of the assignment the caller may read
//
// The route is the teacher's: the student who owns the work, another's, an
// unknown and a malformed work are the same not_found (C-23). Only numbers per
// student leave the database, never text; the class's numbers never leave the
// server (server/review-flags averages them and hides a class below five).
//
// A class member whose work the readers refuse (ZD403/ZD404) is left out, in a
// PL/pgSQL block that catches its own error: withActor refuses SAVEPOINT, so the
// block keeps the transaction alive and leaves the rows in a transaction setting.
import type { WithActor } from "../index.ts";

export type ReviewFlagFacts = {
  /** The share pasted from an unknown source, 0 to 100; null while no text is recorded. */
  readonly pastedPercent: number | null;
  /** The median gap of the recorded rhythm in ms; null without a gap. */
  readonly medianGapMs: number | null;
  /** How many changes the text was recorded in; null while no text is recorded. */
  readonly changes: number | null;
};

export type ReviewFlagsRead =
  | {
      readonly status: "ok";
      readonly own: ReviewFlagFacts;
      /** The faculty's threshold of pasted_unknown, null while it has none. */
      readonly pastedThresholdPercent: number | null;
      /** One entry per student of the assignment the caller may read, the owner included. */
      readonly classmates: readonly ReviewFlagFacts[];
    }
  | { readonly status: "unauthenticated" | "not_found" | "unavailable" };

export type ReviewFlagsReader = (token: string, documentId: string) => Promise<ReviewFlagsRead>;

/** The facts of one work, with :doc the document id (a parameter or a PL/pgSQL variable). */
const factsOf = (doc: string) => `
SELECT coalesce(sum(c.characters), 0) AS total,
       max(c.percent) FILTER (WHERE c.kind = 'pasted_unknown') AS pasted,
       coalesce(sum(c.changes), 0) AS changes,
       (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY g)
          FROM app.input_rhythm_read(${doc}) r CROSS JOIN LATERAL unnest(r.gaps_ms) g) AS gap
  FROM app.work_origin_composition_v2(${doc}) c`;

const ACCESS_SQL = `SELECT assignment_id::text AS "assignmentId", is_owner AS "isOwner"
  FROM app.origin_work_access($1, false)`;

const OWN_SQL = `SELECT f.total, f.pasted, f.changes, f.gap,
       (SELECT s.threshold_percent FROM app.work_origin_threshold_status_v2($1) s
         WHERE s.kind = 'pasted_unknown') AS threshold
  FROM (${factsOf("$1")}) f`;

// One work per student: the composition and the rhythm are kept per assignment
// and student, so any of the student's works of the assignment gives the same facts.
const CLASS_BLOCK = `
DO $review_flags$
DECLARE
  v_work record;
  v_facts record;
  v_rows jsonb := '[]'::jsonb;
BEGIN
  FOR v_work IN
    SELECT w.student_id, min(w.document_id) AS document_id
      FROM app.assignment_works(current_setting('ductus.review_flags_assignment')::uuid) w
     GROUP BY w.student_id
  LOOP
    BEGIN
      ${factsOf("v_work.document_id").trim()} INTO v_facts;
      v_rows := v_rows || jsonb_build_array(jsonb_build_object(
        'total', v_facts.total, 'pasted', v_facts.pasted,
        'changes', v_facts.changes, 'gap', v_facts.gap));
    EXCEPTION WHEN SQLSTATE 'ZD403' OR SQLSTATE 'ZD404' THEN
      NULL;
    END;
  END LOOP;
  PERFORM set_config('ductus.review_flags_class', v_rows::text, true);
EXCEPTION WHEN SQLSTATE 'ZD403' OR SQLSTATE 'ZD404' THEN
  PERFORM set_config('ductus.review_flags_class', '[]', true);
END
$review_flags$`;

class Malformed extends Error {}

function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

/** A database number: pg sends numeric as a string and double precision as a number. */
function numberOf(value: unknown, min: number, max: number): number | null {
  if (value === null || value === undefined) return null;
  const number = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof number !== "number" || !Number.isFinite(number) || number < min || number > max) {
    throw new Malformed();
  }
  return number;
}

const MAX_COUNT = Number.MAX_SAFE_INTEGER;

export function factsOfRow(row: Record<string, unknown>): ReviewFlagFacts {
  const total = numberOf(row.total, 0, MAX_COUNT);
  const pasted = numberOf(row.pasted, 0, 100);
  const changes = numberOf(row.changes, 0, MAX_COUNT);
  const gap = numberOf(row.gap, 0, 2_147_483_647);
  if (total === null || changes === null) throw new Malformed();
  const recorded = total > 0;
  return {
    pastedPercent: recorded ? (pasted ?? 0) : null,
    medianGapMs: gap,
    changes: recorded ? changes : null,
  };
}

export function createReviewFlagsReader(withActor: WithActor): ReviewFlagsReader {
  return async (token, documentId) => {
    try {
      return await withActor(token, async (tx): Promise<ReviewFlagsRead> => {
        const access = (await tx.query<Record<string, unknown>>(ACCESS_SQL, [documentId])).rows;
        if (access.length !== 1) return { status: "not_found" };
        const { assignmentId, isOwner } = access[0]!;
        if (typeof isOwner !== "boolean" || typeof assignmentId !== "string") throw new Malformed();
        // The flags are the teacher's (the Lab's contract, c.7817683731).
        if (isOwner) return { status: "not_found" };
        const own = (await tx.query<Record<string, unknown>>(OWN_SQL, [documentId])).rows;
        if (own.length !== 1) throw new Malformed();
        await tx.query("SELECT set_config('ductus.review_flags_assignment', $1, true)", [
          assignmentId,
        ]);
        await tx.query(CLASS_BLOCK);
        const out = await tx.query<{ rows: unknown }>(
          "SELECT current_setting('ductus.review_flags_class', true) AS rows",
        );
        const text = out.rows[0]?.rows;
        const parsed: unknown = typeof text === "string" && text !== "" ? JSON.parse(text) : null;
        if (!Array.isArray(parsed)) throw new Malformed();
        const classmates = parsed.map((row: unknown) => {
          if (row === null || typeof row !== "object" || Array.isArray(row)) throw new Malformed();
          return factsOfRow(row as Record<string, unknown>);
        });
        return {
          status: "ok",
          own: factsOfRow(own[0]!),
          pastedThresholdPercent: numberOf(own[0]!.threshold, 0, 100),
          classmates,
        };
      });
    } catch (thrown) {
      if (thrown instanceof Malformed) return { status: "unavailable" };
      const code = codeOf(thrown);
      if (code === "ZD401") return { status: "unauthenticated" };
      if (code === "ZD403" || code === "ZD404") return { status: "not_found" };
      return { status: "unavailable" };
    }
  };
}
