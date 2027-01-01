import { RECORDED_PRINT_VERSION, type WorkFields } from "../../domain/index.ts";
import type { ActorTransaction, WithActor } from "../index.ts";
import { shownSubmissionIds, withWork, type ResolvedWorkId } from "../work-ref/index.ts";

// ARH-E5: the one reader of which citation style holds; the database resolves
// it: the style of the assignment's template, then citation.style of the
// institution, fpzg when neither names one (20261227462000). Two answers: what
// holds now, for a submitted work too (20261227380600), and the style of a
// work, which a live submission freezes at the value of its moment
// (20261227380700, D-332). The lists give every submission the style of its own
// moment, the withdrawn and returned ones too (20261227479000). With the style of
// a submission comes the version of our printing it was made under (DAN-1684,
// 20261227870000), read in the same statement, and in the lists the build of the
// application that took it (R-189, 20261228220000).
const MINE = "SELECT app.my_citation_style($1::uuid) AS style";
const MINE_SUBMITTED = "SELECT app.my_submitted_citation_style($1::uuid) AS style";
const OF_WORK = "SELECT app.work_citation_style($1) AS style";
const OF_WORK_SUBMITTED = "SELECT app.work_submitted_citation_style($1) AS style";
const MINE_SUBMITTED_VERSION = `${MINE_SUBMITTED}, (SELECT v.print_version
  FROM app.my_submission_print_versions($1::uuid) v WHERE v.holds) AS "printVersion"`;
const OF_WORK_SUBMITTED_VERSION = `${OF_WORK_SUBMITTED}, (SELECT v.print_version
  FROM app.work_submission_print_versions($1) v WHERE v.holds) AS "printVersion"`;
const OF_MY_SUBMISSIONS = `SELECT s.submission_id AS "submissionId", s.citation_style AS style,
    v.print_version AS "printVersion", b.api_version AS "apiVersion", b.components_sha256 AS "componentsSha256"
  FROM app.my_submission_citation_styles($1::uuid) WITH ORDINALITY AS s (submission_id, citation_style, place)
  LEFT JOIN app.my_submission_print_versions($1::uuid) v ON v.submission_id = s.submission_id
  LEFT JOIN app.my_submission_builds($1::uuid) b ON b.submission_id = s.submission_id
  ORDER BY s.place`;
const OF_WORK_SUBMISSIONS = `SELECT s.assignment_id AS "assignmentId", s.submission_id AS "submissionId",
    s.citation_style AS style, v.print_version AS "printVersion",
    b.api_version AS "apiVersion", b.components_sha256 AS "componentsSha256"
  FROM app.work_submission_citation_styles($1) WITH ORDINALITY AS s (assignment_id, submission_id, citation_style, place)
  LEFT JOIN app.work_submission_print_versions($1) v ON v.submission_id = s.submission_id
  LEFT JOIN app.work_submission_builds($1) b ON b.submission_id = s.submission_id
  ORDER BY s.place`;

/** The app.<function> a query calls, for the message of a broken answer. */
const calledBy = (sql: string) => /app\.\w+/u.exec(sql)?.[0];

async function readMine(tx: ActorTransaction, sql: string, assignmentId: string): Promise<string> {
  const { rows } = await tx.query<{ style: unknown }>(sql, [assignmentId]);
  const style = rows[0]?.style;
  if (typeof style !== "string") throw new Error(`${calledBy(sql)} gave no style`);
  return style;
}

async function readOfWork(
  tx: ActorTransaction,
  sql: string,
  documentId: string,
): Promise<string | null> {
  const { rows } = await tx.query<{ style: unknown }>(sql, [documentId]);
  const style = rows[0]?.style;
  if (style !== null && typeof style !== "string") {
    throw new Error(`${calledBy(sql)} gave no style`);
  }
  return style;
}

/** The style of the caller's own work, frozen by a live submission; the caller must be its student. */
export function readMySubmittedCitationStyle(
  tx: ActorTransaction,
  assignmentId: string,
): Promise<string> {
  return readMine(tx, MINE_SUBMITTED, assignmentId);
}

type Refused = { readonly status: "unauthenticated" } | { readonly status: "not_found" };

export type CitationStyleOutcome =
  { readonly status: "ok"; readonly citationStyle: string } | Refused;

/** A version of our printing; null: the submission named none that is a version. */
export type PrintVersion = number | null;

/** The style of a work and the version it is printed under, of the submission that holds. */
export type SubmittedCitationStyleOutcome =
  | {
      readonly status: "ok";
      readonly citationStyle: string;
      readonly printVersion: PrintVersion;
    }
  | Refused;

export type SubmissionCitationStyle = {
  readonly submissionId: string;
  readonly citationStyle: string;
  readonly printVersion: PrintVersion;
  /** The build that took the submission; null: from before the record, or not known. */
  readonly apiVersion: string | null;
  readonly componentsSha256: string | null;
};
export type SubmissionCitationStylesOutcome =
  { readonly status: "ok"; readonly submissions: readonly SubmissionCitationStyle[] } | Refused;

/** The recorded number: 1 and above is a version, 0 is none (20261227870000). */
export function printVersionOf(value: unknown): PrintVersion {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new Error("a submission without a print version");
  }
  return value === 0 ? null : value;
}

/** The style with the version of the submission that holds; without one the version of now. */
async function readSubmitted(tx: ActorTransaction, sql: string, id: string) {
  const { rows } = await tx.query<{ style: unknown; printVersion: unknown }>(sql, [id]);
  const row = rows[0];
  if (row?.style === null) return null;
  if (row === undefined || typeof row.style !== "string")
    throw new Error(`${calledBy(sql)} gave no style`);
  return {
    citationStyle: row.style,
    printVersion:
      row.printVersion === null ? RECORDED_PRINT_VERSION : printVersionOf(row.printVersion),
  };
}

async function outcomeOf<T extends object>(
  read: () => Promise<T | null>,
): Promise<({ readonly status: "ok" } & T) | Refused> {
  try {
    const value = await read();
    return value === null ? { status: "not_found" } : { status: "ok", ...value };
  } catch (thrown) {
    const code = thrown instanceof Error && "code" in thrown ? thrown.code : undefined;
    if (code === "ZD401") return { status: "unauthenticated" };
    if (code === "ZD403") return { status: "not_found" };
    throw thrown;
  }
}

const styleOutcome = (read: () => Promise<string | null>): Promise<CitationStyleOutcome> =>
  outcomeOf(async () => {
    const citationStyle = await read();
    return citationStyle === null ? null : { citationStyle };
  });

/** The current style for the caller's assignment; not the caller's assignment is not_found (C-23). */
export function readAssignmentCitationStyle(
  withActor: WithActor,
  token: string,
  assignmentId: string,
): Promise<CitationStyleOutcome> {
  return styleOutcome(() => withActor(token, (tx) => readMine(tx, MINE, assignmentId)));
}

/** readMySubmittedCitationStyle in its own transaction, with the print version of the work. */
export function readAssignmentSubmittedCitationStyle(
  withActor: WithActor,
  token: string,
  assignmentId: string,
): Promise<SubmittedCitationStyleOutcome> {
  return outcomeOf(() =>
    withActor(token, async (tx) => {
      const read = await readSubmitted(tx, MINE_SUBMITTED_VERSION, assignmentId);
      if (read === null) throw new Error(`${calledBy(MINE_SUBMITTED)} gave no style`);
      return read;
    }),
  );
}

/**
 * The current style for one work, for a teacher or mentor of it. A work the caller may not
 * read and one that is not there are one not_found (C-23). Anything else throws.
 */
export function readWorkCitationStyle(
  withActor: WithActor,
  token: string,
  documentId: string,
): Promise<CitationStyleOutcome> {
  return styleOutcome(() =>
    withWork(withActor, token, documentId, (tx, { id }) => readOfWork(tx, OF_WORK, id)),
  );
}

/** readWorkCitationStyle with the style and the print version of the work, frozen by a live submission. */
export function readWorkSubmittedCitationStyle(
  withActor: WithActor,
  token: string,
  documentId: string,
): Promise<SubmittedCitationStyleOutcome> {
  return outcomeOf(() =>
    withWork(withActor, token, documentId, (tx, { id }) =>
      readSubmitted(tx, OF_WORK_SUBMITTED_VERSION, id),
    ),
  );
}

type StyleRow = {
  readonly assignmentId?: unknown;
  readonly submissionId: unknown;
  readonly style: unknown;
  readonly printVersion: unknown;
  readonly apiVersion?: unknown;
  readonly componentsSha256?: unknown;
};

const textOrNull = (value: unknown) => (typeof value === "string" ? value : null);

function submissionStyle(sql: string, row: StyleRow): SubmissionCitationStyle {
  if (typeof row.submissionId !== "string" || typeof row.style !== "string") {
    throw new Error(`${calledBy(sql)} gave no style`);
  }
  return {
    submissionId: row.submissionId,
    citationStyle: row.style,
    printVersion: printVersionOf(row.printVersion),
    apiVersion: textOrNull(row.apiVersion),
    componentsSha256: textOrNull(row.componentsSha256),
  };
}

/** The style of every submission of the caller for the assignment, the oldest first. */
export function readAssignmentSubmissionCitationStyles(
  withActor: WithActor,
  token: string,
  assignmentId: string,
): Promise<SubmissionCitationStylesOutcome> {
  return outcomeOf(() =>
    withActor(token, async (tx) => {
      const { rows } = await tx.query<StyleRow>(OF_MY_SUBMISSIONS, [assignmentId]);
      return { submissions: rows.map((row) => submissionStyle(OF_MY_SUBMISSIONS, row)) };
    }),
  );
}

/**
 * The style of every submission of one work, the oldest first, for a teacher or mentor of it.
 * The ids are the ones the caller may be shown. Not readable is not_found, as in
 * readWorkCitationStyle; a work without a submission is an empty list.
 */
export function readWorkSubmissionCitationStyles(
  withActor: WithActor,
  token: string,
  documentId: string,
): Promise<SubmissionCitationStylesOutcome> {
  return outcomeOf(() =>
    withWork(withActor, token, documentId, async (tx, { id }) => {
      const { rows } = await tx.query<StyleRow>(OF_WORK_SUBMISSIONS, [id]);
      const first = rows[0];
      if (first === undefined) return null;
      // One row without a submission: the work is readable and nothing was submitted.
      if (rows.length === 1 && first.submissionId === null) return { submissions: [] };
      if (typeof first.assignmentId !== "string") {
        throw new Error(`${calledBy(OF_WORK_SUBMISSIONS)} gave no assignment`);
      }
      const styles = rows.map((row) => submissionStyle(OF_WORK_SUBMISSIONS, row));
      const shown = await shownSubmissionIds(
        tx,
        first.assignmentId,
        styles.map(({ submissionId }) => submissionId),
      );
      return {
        submissions: styles.flatMap(({ submissionId, ...style }) => {
          const shownId = shown.get(submissionId);
          return shownId === undefined ? [] : [{ submissionId: shownId, ...style }];
        }),
      };
    }),
  );
}

// LEKTA-IZVOZ-STIL (DAN-1678): the assignment of a work its student exports. The first query is the
// work the caller holds. The second is for the other members of a team with a shared document: the
// project stands under its holder, so the assignment is the one whose record names the document.
const OWN_ASSIGNMENT = `SELECT p.assignment_id::text AS "assignmentId"
  FROM evidence.document d
  JOIN evidence.project p
    ON p.id = d.project_id AND p.institution_id = d.institution_id AND p.principal_id = d.principal_id
 WHERE d.id = $1`;
const TEAM_ASSIGNMENT = `WITH shared AS MATERIALIZED (
  SELECT w.assignment_id FROM app.student_workspace() w
   WHERE app.assignment_team_document_mode(w.assignment_id) = 'shared_document'
), team AS MATERIALIZED (
  SELECT DISTINCT s.assignment_id, t.team_id
    FROM shared s CROSS JOIN LATERAL app.student_team(s.assignment_id) t
   WHERE t.row_kind = 'member'
)
SELECT DISTINCT t.assignment_id::text AS "assignmentId"
  FROM team t CROSS JOIN LATERAL app.team_document_record(t.assignment_id, t.team_id) r
 WHERE r.document_id = $1`;

async function assignmentOfOwnWork(tx: ActorTransaction, id: ResolvedWorkId): Promise<string> {
  for (const sql of [OWN_ASSIGNMENT, TEAM_ASSIGNMENT]) {
    const { rows } = await tx.query<{ assignmentId: unknown }>(sql, [id]);
    if (rows.length === 0) continue;
    const assignmentId = rows[0]?.assignmentId;
    if (rows.length > 1 || typeof assignmentId !== "string") break;
    return assignmentId;
  }
  throw new Error("export citation style: no assignment");
}

/**
 * The style an export of a work prints: that of the submission it follows, or the one of now when
 * it follows none. For a caller who may export the work, in the transaction that decided which
 * submission that is. `submissionId` is the real id, which never leaves the server. A submission
 * without its style, and anything else the database does not answer, throws: a file the student
 * keeps never gets another style in its place.
 */
export async function readExportCitationStyle(
  tx: ActorTransaction,
  id: ResolvedWorkId,
  submissionId: string | null,
): Promise<string> {
  // No row: the caller is not a teacher or mentor of the work, so they export it as its student.
  const asTeacher = await tx.query<StyleRow>(OF_WORK_SUBMISSIONS, [id]);
  const assignmentId = asTeacher.rows.length === 0 ? await assignmentOfOwnWork(tx, id) : null;
  if (submissionId === null) {
    const style =
      assignmentId === null
        ? await readOfWork(tx, OF_WORK, id)
        : await readMine(tx, MINE, assignmentId);
    if (style === null) throw new Error("export citation style: no style");
    return style;
  }
  const rows =
    assignmentId === null
      ? asTeacher.rows
      : (await tx.query<StyleRow>(OF_MY_SUBMISSIONS, [assignmentId])).rows;
  const followed = rows.filter((row) => row.submissionId === submissionId);
  if (followed.length !== 1) throw new Error("export citation style: no submission");
  return submissionStyle(OF_WORK_SUBMISSIONS, followed[0]!).citationStyle;
}

// LEKTA-IZVOZ-STIL: one statement, so one snapshot. The revision asked for has to be the submitted
// one; app.work_export_rules names the submission of that revision, and its style is the one the
// work was submitted under.
const OF_ASSIGNMENT = `SELECT w.student_id::text AS "studentId", s.requested_minute AS "requestedMinute",
    r.submission_id::text AS "submissionId", c.citation_style AS style,
    v.print_version AS "printVersion", f.title, f.mentor
  FROM unnest($2::uuid[], $3::text[], $4::bigint[]) AS w (student_id, document_id, revision)
  JOIN app.assignment_submissions($1::uuid) s
    ON s.student_id = w.student_id AND s.submitted AND s.revision = w.revision
  CROSS JOIN LATERAL app.work_export_rules(w.document_id, w.revision) r
  LEFT JOIN LATERAL app.work_submission_citation_styles(w.document_id) c
    ON c.submission_id = r.submission_id
  LEFT JOIN LATERAL app.work_submission_print_versions(w.document_id) v
    ON v.submission_id = r.submission_id
  LEFT JOIN LATERAL app.work_export_print_fields(w.document_id, r.submission_id) f ON true`;

export type SubmittedRevision = {
  readonly studentId: string;
  readonly documentId: string;
  readonly revision: number;
};
export type SubmittedRevisionStyle = {
  /** ISO UTC, always on a whole minute, as in the list of the submissions. */
  readonly requestedMinute: string;
  readonly citationStyle: string;
  readonly printVersion: PrintVersion;
  /** What the fields "title" and "mentor" of the text print. */
  readonly fields: WorkFields;
};

/**
 * The style of the submission of each given revision of an assignment, by student, for its
 * teacher. A revision that is not the submitted one any more has no entry: the caller has the text
 * of another submission. A submission without its style throws.
 */
export async function readSubmittedRevisionStyles(
  tx: ActorTransaction,
  assignmentId: string,
  works: readonly SubmittedRevision[],
): Promise<ReadonlyMap<string, SubmittedRevisionStyle>> {
  const styles = new Map<string, SubmittedRevisionStyle>();
  if (works.length === 0) return styles;
  const { rows } = await tx.query<
    StyleRow & { studentId: unknown; requestedMinute: unknown; title: unknown; mentor: unknown }
  >(OF_ASSIGNMENT, [
    assignmentId,
    works.map((work) => work.studentId),
    works.map((work) => work.documentId),
    works.map((work) => work.revision),
  ]);
  for (const row of rows) {
    const { studentId, requestedMinute, title, mentor } = row;
    const { citationStyle, printVersion } = submissionStyle(OF_WORK_SUBMISSIONS, row);
    if (
      typeof studentId !== "string" ||
      styles.has(studentId) ||
      !(requestedMinute instanceof Date) ||
      !Number.isFinite(requestedMinute.getTime()) ||
      typeof title !== "string" ||
      (mentor !== null && typeof mentor !== "string")
    )
      throw new Error("submitted revision style: row");
    styles.set(studentId, {
      requestedMinute: requestedMinute.toISOString(),
      citationStyle,
      printVersion,
      fields: { title, mentor },
    });
  }
  return styles;
}
