// R-73: under which version of the application and which rules every submission
// of a work was taken, for the notice of the evidence export. One transaction
// of the web role: the package names the assignment under the session's RLS (as
// evidence-export.ts, so nobody else's work is found), and four existing readers
// of the student of that assignment answer the rest, in one statement:
//   app.my_submission_citation_styles  the submissions, the oldest first, with their style
//   app.my_submission_print_versions   the version of our printing, and which one holds
//   app.my_submission_builds           the API version and the components (R-189, #2086)
//   app.my_submitted_rules             the release and the profile of the formatting
//                                      rules, recorded for the submission that holds only
// A person who is no longer a student of the assignment still exports their
// evidence, but those readers refuse them (ZD403): not_listed, never an empty
// list, which would say that nothing was submitted. Nothing is written.
import type { WithActor } from "../index.ts";
import { printVersionOf } from "../settings/index.ts";
import { codeOf } from "../portable-record/index.ts";

/** One submission. A null says that the submission recorded none, never that one is guessed. */
export type SubmittedUnder = {
  readonly submissionId: string;
  readonly apiVersion: string | null;
  readonly componentsSha256: string | null;
  readonly citationStyle: string;
  readonly printVersion: number | null;
  /** The formatting rules of the submission that holds; null for every other one. */
  readonly rules: { readonly release: string | null; readonly profileId: string | null } | null;
};

export type SubmittedUnderRead =
  | { readonly status: "read"; readonly submissions: readonly SubmittedUnder[] }
  | { readonly status: "not_listed" }
  | { readonly status: "unauthorized" };

/** The submissions of the caller's own work `documentId`, the oldest first. */
export type SubmittedUnderReader = (
  token: string,
  documentId: string,
) => Promise<SubmittedUnderRead>;

const ASSIGNMENT_SQL = `SELECT DISTINCT j.assignment_id::text AS "assignmentId"
  FROM evidence.package p
  JOIN evidence.project j ON j.id = p.project_id AND j.institution_id = p.institution_id
 WHERE p.document_id = $1`;
const SUBMISSIONS_SQL = `SELECT s.submission_id::text AS "submissionId", s.citation_style AS "citationStyle",
       v.print_version AS "printVersion", b.api_version AS "apiVersion",
       b.components_sha256 AS "componentsSha256", v.holds,
       r.lekta_release AS "release", r.profile_id AS "profileId"
  FROM app.my_submission_citation_styles($1::uuid) WITH ORDINALITY AS s (submission_id, citation_style, place)
  JOIN app.my_submission_print_versions($1::uuid) v ON v.submission_id = s.submission_id
  LEFT JOIN app.my_submission_builds($1::uuid) b ON b.submission_id = s.submission_id
  LEFT JOIN app.my_submitted_rules($1::uuid) r ON v.holds
 ORDER BY s.place`;

const textOrNull = (value: unknown): value is string | null =>
  value === null || typeof value === "string";

function submittedUnder(row: Record<string, unknown>): SubmittedUnder {
  const { submissionId, citationStyle, apiVersion, componentsSha256, holds, release, profileId } =
    row;
  if (
    typeof submissionId !== "string" ||
    typeof citationStyle !== "string" ||
    typeof holds !== "boolean" ||
    !textOrNull(apiVersion) ||
    !textOrNull(componentsSha256) ||
    !textOrNull(release) ||
    !textOrNull(profileId)
  ) {
    throw new Error("submitted under: row");
  }
  return {
    submissionId,
    apiVersion,
    componentsSha256,
    citationStyle,
    printVersion: printVersionOf(row.printVersion),
    rules: holds ? { release, profileId } : null,
  };
}

/** The reader over main's application withActor; the token is only presented, never a parameter. */
export function createSubmittedUnderReader(withActor: WithActor): SubmittedUnderReader {
  return async (token, documentId) => {
    try {
      return await withActor<SubmittedUnderRead>(token, async (tx) => {
        const found = await tx.query<{ assignmentId: unknown }>(ASSIGNMENT_SQL, [documentId]);
        const assignmentId = found.rows[0]?.assignmentId;
        if (found.rows.length !== 1 || typeof assignmentId !== "string")
          return { status: "not_listed" };
        const { rows } = await tx.query<Record<string, unknown>>(SUBMISSIONS_SQL, [assignmentId]);
        return { status: "read", submissions: rows.map(submittedUnder) };
      });
    } catch (error) {
      const code = codeOf(error);
      if (code === "ZD401") return { status: "unauthorized" };
      if (code === "ZD403") return { status: "not_listed" };
      throw error;
    }
  };
}
