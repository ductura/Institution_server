// NF-S-ARHIVA-SRV (Ductus#2071): the port of institution.student_archive()
// (20261223080000), the caller's own works with their submissions, also of a
// course whose student membership is closed, for as long as the work is kept.
// One withActor transaction, one statement (STABLE, nothing written). Who asks
// comes only from the session token; no text of a work is read, so no access
// log row is due (rule 17, server/database/access-log/work-read-paths.ts).
//
// deletesOn comes from the retention catalogue: a work is the class
// "versions". While that period waits for D-30 (null), nothing deletes a work,
// so deletesOn is null; a decided period needs its starting day first, which
// is why a number there makes this read unavailable instead of a guess.
//
// Every row is checked whole: a row the port cannot vouch for makes the whole
// read unavailable, never a partial list.
import { RETENTION_CATALOG } from "../domain/index.ts";

import type { WithActor } from "./with-actor.ts";

export type StudentArchiveSubmission = {
  readonly submittedAt: string;
  readonly afterDeadline: boolean;
  readonly withdrawn: boolean;
};

export type StudentArchiveWork = {
  readonly workId: string;
  readonly workKind: "text" | "slides" | "spreadsheet";
  readonly assignmentId: string;
  readonly assignmentTitle: string;
  readonly courseId: string;
  readonly courseName: string;
  readonly academicYear: string;
  readonly submissions: readonly StudentArchiveSubmission[];
  readonly deletesOn: string | null;
};

export type StudentArchiveRead =
  | { readonly status: "ok"; readonly works: readonly StudentArchiveWork[] }
  | { readonly status: "unauthenticated" | "unavailable" };

export type StudentArchiveReader = (token: string) => Promise<StudentArchiveRead>;

const SQL = `SELECT document_id AS "workId", document_kind AS "workKind",
  assignment_id::text AS "assignmentId", title AS "assignmentTitle",
  course_id::text AS "courseId", course_name AS "courseName",
  academic_year AS "academicYear", submitted_at AS "submittedAt",
  after_deadline AS "afterDeadline", withdrawn
  FROM institution.student_archive()
  ORDER BY academic_year DESC, course_name, title, document_id`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const YEAR = /^\d{4}\/\d{4}$/u;
const KINDS: ReadonlySet<unknown> = new Set(["text", "slides", "spreadsheet"]);

/**
 * The day the retention period deletes a work, or undefined when the
 * catalogue holds a period this read cannot place in time yet.
 */
export function archiveDeletesOn(): string | null | undefined {
  const versions = RETENTION_CATALOG.find((entry) => entry.key === "versions");
  return versions !== undefined && versions.retentionDays === null ? null : undefined;
}

function instant(value: unknown): string | null {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) return null;
  const iso = value.toISOString();
  return /^\d{4}-/u.test(iso) ? iso : null;
}

function text(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

/** The submissions of one row, or null when the three arrays do not agree. */
function submissionsOf(
  times: unknown,
  late: unknown,
  withdrawn: unknown,
): StudentArchiveSubmission[] | null {
  if (!Array.isArray(times) || !Array.isArray(late) || !Array.isArray(withdrawn)) return null;
  if (times.length !== late.length || times.length !== withdrawn.length) return null;
  const read: StudentArchiveSubmission[] = [];
  for (let i = 0; i < times.length; i += 1) {
    const submittedAt = instant(times[i]);
    const afterDeadline: unknown = late[i];
    const gone: unknown = withdrawn[i];
    if (submittedAt === null || typeof afterDeadline !== "boolean" || typeof gone !== "boolean") {
      return null;
    }
    read.push({ submittedAt, afterDeadline, withdrawn: gone });
  }
  return read;
}

/** One row as the route reads it, or null when it is not what the function returns. */
function workOf(
  row: Readonly<Record<string, unknown>>,
  deletesOn: string | null,
): StudentArchiveWork | null {
  const { workId, workKind, assignmentId, assignmentTitle, courseId, courseName, academicYear } =
    row;
  if (
    !text(workId) ||
    workId.length > 256 ||
    !KINDS.has(workKind) ||
    typeof assignmentId !== "string" ||
    !UUID.test(assignmentId) ||
    !text(assignmentTitle) ||
    typeof courseId !== "string" ||
    !UUID.test(courseId) ||
    !text(courseName) ||
    typeof academicYear !== "string" ||
    !YEAR.test(academicYear)
  ) {
    return null;
  }
  const submissions = submissionsOf(row.submittedAt, row.afterDeadline, row.withdrawn);
  if (submissions === null) return null;
  return {
    workId,
    workKind: workKind as StudentArchiveWork["workKind"],
    assignmentId,
    assignmentTitle,
    courseId,
    courseName,
    academicYear,
    submissions,
    deletesOn,
  };
}

/** The code of a database error; a getter or Proxy that throws has none. */
function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

export function createStudentArchiveReader(withActor: WithActor): StudentArchiveReader {
  return async (token) => {
    const deletesOn = archiveDeletesOn();
    if (deletesOn === undefined) return { status: "unavailable" };
    try {
      const works = await withActor(token, async (tx) => {
        const { rows } = await tx.query<Record<string, unknown>>(SQL);
        const read: StudentArchiveWork[] = [];
        const seen = new Set<string>();
        for (const raw of rows) {
          const work = workOf(raw, deletesOn);
          if (work === null || seen.has(work.workId)) return null;
          seen.add(work.workId);
          read.push(work);
        }
        return read;
      });
      return works === null ? { status: "unavailable" } : { status: "ok", works };
    } catch (thrown) {
      return { status: codeOf(thrown) === "ZD401" ? "unauthenticated" : "unavailable" };
    }
  };
}
