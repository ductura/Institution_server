// IDE-F3-SRV-ZASTAVICE-PRAGOVI (Ductus#2074): the facts behind the review flags
// of one work and of its class, read by a teacher of the work. No new right: one
// withActor transaction over the readers a reader of the work already has, all
// STABLE and writing nothing (no audit.access_log row):
//
//   app.origin_work_access          who the caller is to the work (owner or reader)
//   app.work_origin_composition_v2  the share pasted from an unknown source and
//                                   how many changes the text was recorded in
//   app.input_rhythm_read           the gaps of the recorded rhythm (empty while
//                                   the teacher has switched it off)
//   app.work_origin_threshold_status_v2  the faculty's threshold of pasted_unknown
//   app.review_flag_class_facts     the same numbers per student of the assignment
//
// The route is the teacher's: the student who owns the work, another's, an
// unknown and a malformed work are the same not_found (C-23). Only numbers per
// student leave the database, never text; the class's numbers never leave the
// server (server/review-flags averages them and hides a class below five).
//
// The class is one function of the database (ARH-S9a): withActor sends only
// queries, so a DO block and a SAVEPOINT are refused. The function asks the readers
// about each work and leaves out the one they refuse (ZD403/ZD404).
import { workAnalyticsShown, type WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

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

const ACCESS_SQL = `SELECT assignment_id::text AS "assignmentId", is_owner AS "isOwner"
  FROM app.origin_work_access($1, false)`;

const OWN_SQL = `SELECT f.total, f.pasted, f.changes, f.gap,
       (SELECT s.threshold_percent FROM app.work_origin_threshold_status_v2($1) s
         WHERE s.kind = 'pasted_unknown') AS threshold
  FROM (SELECT coalesce(sum(c.characters), 0) AS total,
               max(c.percent) FILTER (WHERE c.kind = 'pasted_unknown') AS pasted,
               coalesce(sum(c.changes), 0) AS changes,
               (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY g)
                  FROM app.input_rhythm_read($1) r CROSS JOIN LATERAL unnest(r.gaps_ms) g) AS gap
          FROM app.work_origin_composition_v2($1) c) f`;

/** One row per student of the assignment; the function judges each work by the readers themselves. */
const CLASS_SQL = "SELECT total, pasted, changes, gap FROM app.review_flag_class_facts($1)";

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
      return await withWork(
        withActor,
        token,
        documentId,
        async (tx, { id }): Promise<ReviewFlagsRead> => {
          const access = (await tx.query<Record<string, unknown>>(ACCESS_SQL, [id])).rows;
          if (access.length !== 1) return { status: "not_found" };
          const { assignmentId, isOwner } = access[0]!;
          if (typeof isOwner !== "boolean" || typeof assignmentId !== "string")
            throw new Malformed();
          // The flags are the teacher's (the Lab's contract, c.7817683731).
          if (isOwner) return { status: "not_found" };
          // EF-217: switched off for the course, they are answered to nobody.
          if (!(await workAnalyticsShown(tx, id, "review_flags"))) return { status: "not_found" };
          const own = (await tx.query<Record<string, unknown>>(OWN_SQL, [id])).rows;
          if (own.length !== 1) throw new Malformed();
          const classRows = await tx.query<Record<string, unknown>>(CLASS_SQL, [id]);
          return {
            status: "ok",
            own: factsOfRow(own[0]!),
            pastedThresholdPercent: numberOf(own[0]!.threshold, 0, 100),
            classmates: classRows.rows.map(factsOfRow),
          };
        },
      );
    } catch (thrown) {
      if (thrown instanceof Malformed) return { status: "unavailable" };
      const code = codeOf(thrown);
      if (code === "ZD401") return { status: "unauthenticated" };
      if (code === "ZD403" || code === "ZD404") return { status: "not_found" };
      return { status: "unavailable" };
    }
  };
}
