// The port of copying the assignments of a course (FUN-KOPIJA-SRV; migration 20261221220000,
// FUN-KOPIJA-BAZA): a teacher of two courses copies every assignment of the source that is not a
// mentorship's into the target, with its rubric and milestones, both dates moved by shiftDays
// calendar days. The write goes through the RPC only, and the author and institution come only
// from the session; the whole call is one transaction, so a refusal writes nothing.
//
// The input is checked here before the database checks it again. Refusals are outcomes, never
// thrown: ZD401 unauthorized, ZD403 not_found (one answer for every refusal, C-23), ZD409
// conflict (the key was used for other copies), ZD422 invalid_input. Anything else is thrown.
import type { WithActor } from "../index.ts";

export type CourseCopyInput = {
  readonly sourceCourseId: string;
  readonly targetCourseId: string;
  readonly requestKey: string;
  /** Calendar days, 0..731. */
  readonly shiftDays: number;
};

export type CourseCopyPair = { readonly sourceId: string; readonly id: string };

export type CourseCopyResult =
  | { readonly status: "copied"; readonly copies: readonly CourseCopyPair[] }
  | { readonly status: "unauthorized" | "not_found" | "conflict" | "invalid_input" };

/** The database's own limits (copy_course_assignments). */
const MAX_SHIFT_DAYS = 731;
const MAX_COPIES = 100;

// The function answers its pairs in its own order (deadline, title, id); ORDINALITY keeps it.
const COPY_SQL = `SELECT c.source_id AS "sourceId", c.copy_id AS "id"
  FROM institution.copy_course_assignments($1::uuid, $2::uuid, $3::uuid, $4::integer)
       WITH ORDINALITY AS c(source_id, copy_id, n)
 ORDER BY c.n`;

const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

const isId = (value: unknown): value is string =>
  typeof value === "string" && LOWER_UUID.test(value);

function codeOf(error: unknown): unknown {
  try {
    return error !== null && typeof error === "object" && "code" in error ? error.code : undefined;
  } catch {
    return undefined;
  }
}

/** The refusals of the RPC, by SQLSTATE. */
const REFUSALS = new Map<unknown, CourseCopyResult>([
  ["ZD401", { status: "unauthorized" }],
  ["ZD403", { status: "not_found" }],
  ["ZD409", { status: "conflict" }],
  ["ZD422", { status: "invalid_input" }],
]);

export function createCourseCopy(withActor: WithActor) {
  return {
    /** The teacher copies the source course's assignments into the target; the pairs. */
    async copy(token: string, input: CourseCopyInput): Promise<CourseCopyResult> {
      if (!isId(input.sourceCourseId) || !isId(input.targetCourseId)) {
        return { status: "not_found" };
      }
      if (
        !isId(input.requestKey) ||
        !Number.isSafeInteger(input.shiftDays) ||
        input.shiftDays < 0 ||
        input.shiftDays > MAX_SHIFT_DAYS
      ) {
        return { status: "invalid_input" };
      }
      try {
        return await withActor(token, async (tx) => {
          const { rows } = await tx.query<{ sourceId: unknown; id: unknown }>(COPY_SQL, [
            input.sourceCourseId,
            input.targetCourseId,
            input.requestKey,
            input.shiftDays,
          ]);
          // Confirmed inside the transaction, so an answer that is not distinct pairs of ids
          // rolls every copy back.
          const copies: CourseCopyPair[] = [];
          const seen = new Set<string>();
          for (const { sourceId, id } of rows) {
            if (!isId(sourceId) || !isId(id) || seen.has(sourceId) || seen.has(id)) {
              throw new Error("unconfirmed course copy");
            }
            seen.add(sourceId).add(id);
            copies.push({ sourceId, id });
          }
          if (copies.length > MAX_COPIES) throw new Error("unconfirmed course copy");
          return { status: "copied", copies };
        });
      } catch (error) {
        const refusal = REFUSALS.get(codeOf(error));
        if (refusal !== undefined) return refusal;
        throw error;
      }
    },
  };
}

export type CourseCopy = ReturnType<typeof createCourseCopy>;
