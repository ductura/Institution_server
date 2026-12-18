// UVOZ-VECI-PROJEKTNI-SRV: what the size limit of an import depends on, the
// slug of the session's institution and the work type of the current version
// of the assignment. Read in the caller's own transaction, under RLS: a work or
// an assignment the caller may not see gives no work type (the faculty's
// default limit then holds), never an error that tells it apart. Nothing is
// written. Any failure or a row of an unexpected shape is unavailable.
import type { WithActor } from "../index.ts";

export type ImportSizeContext =
  | {
      readonly status: "read";
      readonly slug: string | null;
      readonly workType: string | null;
    }
  | { readonly status: "unavailable" };

export type ImportSizeContextReader = {
  /** For a work, by its document id (work.imports.post and .preview). */
  byDocument(token: string, documentId: string): Promise<ImportSizeContext>;
  /** For an assignment, by its id (work.attachments.post). */
  byAssignment(token: string, assignmentId: string): Promise<ImportSizeContext>;
};

const BY_DOCUMENT = `SELECT app.current_institution_slug() AS slug, (
  SELECT v.work_type
  FROM evidence.document d
  JOIN evidence.project p
    ON p.id = d.project_id AND p.institution_id = d.institution_id AND p.principal_id = d.principal_id
  JOIN institution.assignment a ON a.id = p.assignment_id
  JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
  WHERE d.id = $1
    AND d.principal_id = (SELECT app.current_user_id())
    AND d.institution_id = (SELECT app.current_institution_id())
    AND app.work_document_in_assignment(d.id, a.id)
  LIMIT 1
) AS "workType"`;

const BY_ASSIGNMENT = `SELECT app.current_institution_slug() AS slug, (
  SELECT v.work_type
  FROM institution.assignment a
  JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
  WHERE a.id = $1::uuid
  LIMIT 1
) AS "workType"`;

const UNAVAILABLE = { status: "unavailable" } as const;
const textOrNull = (value: unknown): value is string | null =>
  value === null || (typeof value === "string" && value.length >= 1 && value.length <= 64);

export function createImportSizeContextReader(withActor: WithActor): ImportSizeContextReader {
  const read = async (token: string, sql: string, id: string): Promise<ImportSizeContext> => {
    try {
      const rows = await withActor(
        token,
        async (tx) => (await tx.query<Record<string, unknown>>(sql, [id])).rows,
      );
      const [row] = rows;
      if (rows.length !== 1 || row === undefined) return UNAVAILABLE;
      const { slug, workType } = row;
      if (!textOrNull(slug) || !textOrNull(workType)) return UNAVAILABLE;
      return { status: "read", slug, workType };
    } catch {
      return UNAVAILABLE;
    }
  };
  return {
    byDocument: (token, documentId) => read(token, BY_DOCUMENT, documentId),
    byAssignment: (token, assignmentId) => read(token, BY_ASSIGNMENT, assignmentId),
  };
}
