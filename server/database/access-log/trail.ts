// NF-A-TRAG-PRISTUPA-SRV (Ductus#2071; PRODUCT §3, §6): the reader of
// institution.work-access.get, the institution's audit trail of the openings
// of works for a confirmed administrator. One call of
// app.institution_work_access (migration 20261223040000), which decides who
// may read (ZD401, ZD403), checks the input (ZD422) and the filters (ZD404 for
// another institution's or an unknown work or person) and cuts the page. The
// page is asked one row longer, so the answer says whether a next page exists
// and never how many rows there are (D-274 MQ10). Every row is checked here;
// a row outside the closed lists or with a broken shape makes the whole read
// "unavailable", never a shorter page. In the same transaction the session's
// account and institution are read, for the record of the read (log_read).
import type { ActorTransaction, WithActor } from "../index.ts";
import { resolveWork, shownWorkIds } from "../work-ref/index.ts";

/** What a page is cut from; every field already checked by the route. */
export type WorkAccessTrailFilter = {
  readonly documentId: string | null;
  readonly personId: string | null;
  /** Inclusive, as an ISO instant. */
  readonly since: string | null;
  /** Exclusive, as an ISO instant. */
  readonly until: string | null;
  /** Rows before this page: (page − 1) × size. */
  readonly offset: number;
  /** Rows on a page. */
  readonly limit: number;
};

export type WorkAccessTrailName = { readonly givenName: string; readonly familyName: string };

export type WorkAccessTrailRow = {
  readonly id: string;
  readonly at: string;
  readonly readerRole: (typeof READER_ROLES)[number] | "unknown";
  readonly surface: (typeof SURFACES)[number] | "unknown";
  readonly reader: { readonly id: string; readonly name: WorkAccessTrailName | null } | null;
  readonly work: {
    readonly documentId: string;
    readonly assignmentTitle: string | null;
    readonly owner: WorkAccessTrailName | null;
  };
  readonly course: { readonly id: string; readonly name: string; readonly academicYear: string };
};

export type WorkAccessTrailResult =
  | {
      status: "ok";
      entries: WorkAccessTrailRow[];
      more: boolean;
      /** The reader of the trail, for the record of the read. */
      viewer: { readonly userId: string; readonly institutionId: string };
    }
  | { status: "unauthenticated" | "forbidden" | "not_found" | "invalid" | "unavailable" };

export type WorkAccessTrail = {
  read(token: string, filter: WorkAccessTrailFilter): Promise<WorkAccessTrailResult>;
};

const READER_ROLES = ["teacher", "mentor", "seminar_teacher", "peer_reviewer"] as const;
const SURFACES = [
  "live_view",
  "process_summary",
  "fast_path",
  "replay",
  "submitted_text",
  "declaration",
] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const YEAR = /^\d{4}\/\d{4}$/u;

export const WORK_ACCESS_TRAIL_SQL = `SELECT entry_id AS "entryId",
       opened_at AS "openedAt",
       surface,
       reader_role AS "readerRole",
       reader_id AS "readerId",
       reader_given_name AS "readerGivenName",
       reader_family_name AS "readerFamilyName",
       document_id AS "documentId",
       assignment_title AS "assignmentTitle",
       owner_given_name AS "ownerGivenName",
       owner_family_name AS "ownerFamilyName",
       course_id AS "courseId",
       course_name AS "courseName",
       academic_year AS "academicYear"
  FROM app.institution_work_access($1::text, $2::uuid, $3::timestamptz, $4::timestamptz, $5::integer, $6::integer)`;
const VIEWER_SQL = `SELECT user_id AS "userId", institution_id AS "institutionId" FROM app.current_actor()`;

const REFUSALS: ReadonlyMap<string, WorkAccessTrailResult["status"]> = new Map([
  ["ZD401", "unauthenticated"],
  ["ZD403", "forbidden"],
  ["ZD404", "not_found"],
  ["ZD422", "invalid"],
]);

const member = <T extends string>(values: readonly T[], value: unknown): value is T =>
  typeof value === "string" && (values as readonly string[]).includes(value);

const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;

/** Both parts or none; half a name is a broken row. */
function nameOf(given: unknown, family: unknown): WorkAccessTrailName | null | undefined {
  if (given === null && family === null) return null;
  if (text(given) && text(family)) return { givenName: given, familyName: family };
  return undefined;
}

/** One checked row, or undefined for a row the read cannot vouch for. */
export function workAccessTrailRowOf(row: Record<string, unknown>): WorkAccessTrailRow | undefined {
  const opened = row.openedAt;
  if (!(opened instanceof Date) || Number.isNaN(opened.getTime())) return undefined;
  // The stored interval starts on a whole minute.
  if (opened.getTime() % 60_000 !== 0) return undefined;
  if (typeof row.entryId !== "string" || !UUID.test(row.entryId)) return undefined;
  // A role or a surface a later migration adds reads as unknown, never as
  // another; a reader in an unknown role is not identified (it may be a student).
  if (!text(row.readerRole) || !text(row.surface)) return undefined;
  const readerRole = member(READER_ROLES, row.readerRole) ? row.readerRole : "unknown";
  const surface =
    row.surface === "shared_text"
      ? "live_view"
      : member(SURFACES, row.surface)
        ? row.surface
        : "unknown";
  const readerName = nameOf(row.readerGivenName, row.readerFamilyName);
  if (readerName === undefined) return undefined;
  let reader: WorkAccessTrailRow["reader"];
  if (readerRole === "peer_reviewer") {
    // A peer reviewer is never identified, whatever the row holds.
    if (row.readerId !== null || readerName !== null) return undefined;
    reader = null;
  } else if (readerRole === "unknown") {
    reader = null;
  } else {
    if (typeof row.readerId !== "string" || !UUID.test(row.readerId)) return undefined;
    reader = { id: row.readerId, name: readerName };
  }
  const owner = nameOf(row.ownerGivenName, row.ownerFamilyName);
  if (owner === undefined || !text(row.documentId)) return undefined;
  if (!(row.assignmentTitle === null || text(row.assignmentTitle))) return undefined;
  if (typeof row.courseId !== "string" || !UUID.test(row.courseId)) return undefined;
  if (
    !text(row.courseName) ||
    typeof row.academicYear !== "string" ||
    !YEAR.test(row.academicYear)
  ) {
    return undefined;
  }
  return {
    id: row.entryId,
    at: opened.toISOString(),
    readerRole,
    surface,
    reader,
    work: { documentId: row.documentId, assignmentTitle: row.assignmentTitle, owner },
    course: { id: row.courseId, name: row.courseName, academicYear: row.academicYear },
  };
}

function refusalOf(error: unknown): WorkAccessTrailResult {
  let code: unknown;
  try {
    code = error !== null && typeof error === "object" && "code" in error ? error.code : undefined;
  } catch {
    code = undefined;
  }
  const status = typeof code === "string" ? REFUSALS.get(code) : undefined;
  return { status: status ?? "unavailable" } as WorkAccessTrailResult;
}

/**
 * The work the filter means. An administrator who teaches the assignment names
 * it by the id shown to them; to one who does not, a work goes by its own id,
 * and what it may read stays the database function's.
 */
async function workAskedFor(tx: ActorTransaction, ref: string): Promise<string> {
  const { id } = await resolveWork(tx, ref);
  if (id === ref) return ref;
  const shown = await shownWorkIds(tx, [ref, id]);
  return shown.has(ref) || shown.has(id) ? id : ref;
}

/** Each row under the id its work is shown by; a withheld id takes the owner's name with it. */
async function asShown(
  tx: ActorTransaction,
  rows: readonly Record<string, unknown>[],
): Promise<Record<string, unknown>[]> {
  const works = rows.map((row) => row.documentId).filter(text);
  if (works.length === 0) return [...rows];
  const shown = await shownWorkIds(tx, [...new Set(works)]);
  return rows.map((row) => {
    const shownId = text(row.documentId) ? shown.get(row.documentId) : undefined;
    return shownId === undefined || shownId === row.documentId
      ? row
      : { ...row, documentId: shownId, ownerGivenName: null, ownerFamilyName: null };
  });
}

export function createWorkAccessTrail(withActor: WithActor): WorkAccessTrail {
  return {
    async read(token, filter) {
      let rows: readonly Record<string, unknown>[];
      let viewer: Record<string, unknown> | undefined;
      try {
        ({ rows, viewer } = await withActor(token, async (tx) => {
          const page = await tx.query<Record<string, unknown>>(WORK_ACCESS_TRAIL_SQL, [
            filter.documentId === null ? null : await workAskedFor(tx, filter.documentId),
            filter.personId,
            filter.since,
            filter.until,
            filter.limit + 1,
            filter.offset,
          ]);
          const actor = await tx.query<Record<string, unknown>>(VIEWER_SQL, []);
          return { rows: await asShown(tx, page.rows), viewer: actor.rows[0] };
        }));
      } catch (error) {
        return refusalOf(error);
      }
      if (
        viewer === undefined ||
        typeof viewer.userId !== "string" ||
        typeof viewer.institutionId !== "string" ||
        rows.length > filter.limit + 1
      ) {
        return { status: "unavailable" };
      }
      const entries: WorkAccessTrailRow[] = [];
      for (const row of rows.slice(0, filter.limit)) {
        const entry = workAccessTrailRowOf(row);
        if (entry === undefined) return { status: "unavailable" };
        entries.push(entry);
      }
      return {
        status: "ok",
        entries,
        more: rows.length > filter.limit,
        viewer: { userId: viewer.userId, institutionId: viewer.institutionId },
      };
    },
  };
}
