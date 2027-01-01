import {
  createWorkExportFormatReader,
  type WorkExportFormatReader,
  namesWithheld,
  readWorkExport,
  withWork,
  type ActorTransaction,
  type ResolvedWorkId,
  type WorkExportFormat,
  type WithActor,
} from "../../database/index.ts";

// Materialize the authorization before calling the side-effecting live reader.
// The owner predicate binds the requested document to this assignment. The
// mentor predicate additionally requires an active teaching relation to this
// mentorship, which a course teacher or a delegated reader cannot satisfy.
const READ_SQL = `WITH actor AS MATERIALIZED (
  SELECT coalesce(institution_display_name, institution_slug) AS institution, display_name AS name
  FROM app.my_account()
), allowed AS MATERIALIZED (
  SELECT $2::text AS "documentId", v.title, actor.name AS student
  FROM actor
  JOIN institution.assignment a ON a.id = $1::uuid
  JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
  WHERE app.work_document_in_assignment($2, a.id)
  UNION ALL
  SELECT w.document_id, v.title, n.given_name || ' ' || n.family_name
  FROM actor
  JOIN institution.assignment a ON a.id = $1::uuid
  JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
  CROSS JOIN LATERAL app.assignment_works(a.id) w
  LEFT JOIN LATERAL app.teacher_assignment_names(a.id) n ON n.student_id = w.student_id
  WHERE a.mentorship_id IS NOT NULL AND institution.actor_mentorship_role(a.mentorship_id) = 'teacher'
    AND w.document_id = $2
)
SELECT actor.institution, source.title, source.student, source.outcome, source.hash, source.body
FROM actor LEFT JOIN LATERAL (
  SELECT allowed.title, allowed.student, live.outcome, live.content_hash AS hash, live.body
  FROM allowed CROSS JOIN LATERAL collaboration.read_live_state(allowed."documentId", NULL) live
) source ON true`;

// LEKTA-PDF-NASTAVNIK (DAN-1683, attack plan Ductus#2096): the teacher of the assignment. The
// function names the assignment of the work, writes nothing and refuses with ZD403, so a work of
// another assignment is refused before its text is read and leaves no row in the access log.
const TEACHER_SQL = `SELECT w.assignment_id::text AS "assignmentId", w.is_owner AS "isOwner", v.title
FROM app.origin_work_access($1, false) w
LEFT JOIN institution.assignment a ON a.id = w.assignment_id
LEFT JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version`;

export type PdfSource =
  | ({
      status: "found";
      kind: "saved" | "submitted";
      /** Left out for a stored version, whose text comes straight from the database. */
      hash?: string;
      body: string;
      title: string;
      institution: string;
      student: string;
      /** When this text was stored; absent where no stored version is known to hold it. */
      savedAt?: string;
    } & WorkExportFormat)
  | { status: "unauthorized" | "not_found" | "unavailable" };

export type ReadPdfSource = (
  token: string,
  assignment: string,
  document: string,
) => Promise<PdfSource>;

type Found = Omit<Extract<PdfSource, { status: "found" }>, keyof WorkExportFormat>;

/**
 * The work for the teacher of the assignment: the text, the circle and the access log row of
 * app.read_work_export, as for the Word file. The name is never on the pages, as in Word. The
 * owner stays on the path of the student, whatever that path answered.
 */
async function readForTeacher(
  tx: ActorTransaction,
  assignment: string,
  id: ResolvedWorkId,
  institution: string,
): Promise<Found | Exclude<PdfSource, { status: "found" }>> {
  const { rows } = await tx.query<Record<string, unknown>>(TEACHER_SQL, [id]);
  const row = rows[0];
  if (rows.length !== 1 || row === undefined) return { status: "unavailable" };
  if (row.isOwner !== false || row.assignmentId !== assignment.toLowerCase())
    return { status: "not_found" };
  const source = await readWorkExport(tx, id, null);
  if (source.status === "not_found") return { status: "not_found" };
  if (source.status !== "found" || (typeof row.title !== "string" && row.title !== null))
    return { status: "unavailable" };
  const { kind, body, savedAt } = source;
  return { status: "found", kind, body, savedAt, title: row.title ?? "", institution, student: "" };
}

export function readPdfSource(
  withActor: WithActor,
  readFormat: WorkExportFormatReader = createWorkExportFormatReader(withActor),
): ReadPdfSource {
  return async (token, assignment, document) => {
    try {
      const formatOf = await readFormat(token, document, null);
      const source = await withWork(withActor, token, document, async (tx, { id }) => {
        const { rows } = await tx.query<Record<string, unknown>>(READ_SQL, [assignment, id]);
        const row = rows[0];
        if (rows.length !== 1 || row === undefined) return { status: "unavailable" as const };
        if (row.outcome === "empty") return { status: "not_found" as const };
        if (row.outcome === null)
          return typeof row.institution === "string"
            ? readForTeacher(tx, assignment, id, row.institution)
            : { status: "unavailable" as const };
        if (
          (row.outcome !== "state" && row.outcome !== "submitted") ||
          typeof row.institution !== "string" ||
          typeof row.title !== "string" ||
          (typeof row.student !== "string" && row.student !== null) ||
          typeof row.hash !== "string" ||
          typeof row.body !== "string"
        )
          return { status: "unavailable" as const };
        // The live state has no time of its own. A submitted work prints the time of the stored
        // version with the same text, so the file is the same on every day it is made.
        const stored = row.outcome === "submitted" ? await readWorkExport(tx, id, null) : undefined;
        return {
          status: "found" as const,
          ...(stored?.status === "found" &&
            stored.body === row.body && { savedAt: stored.savedAt }),
          kind: row.outcome === "submitted" ? ("submitted" as const) : ("saved" as const),
          hash: row.hash,
          body: row.body,
          title: row.title,
          institution: row.institution,
          // No name on the pages while the assignment withholds the names.
          student: (await namesWithheld(tx, assignment)) ? "" : (row.student ?? ""),
        };
      });
      return source.status === "found" ? { ...source, ...(await formatOf(source.kind)) } : source;
    } catch (error) {
      const code = error instanceof Error && "code" in error ? error.code : undefined;
      if (code === "ZD401") return { status: "unauthorized" };
      if (code === "ZD403") return { status: "not_found" };
      return { status: "unavailable" };
    }
  };
}
