import { RECORDED_PRINT_VERSION } from "../../domain/index.ts";
import type { ActorTransaction, WithActor } from "../index.ts";
import { shownSubmissionIds, withWork } from "../work-ref/index.ts";

// ARH-E5: the one reader of which citation style holds; the database resolves
// it: the style of the assignment's template, then citation.style of the
// institution, fpzg when neither names one (20261227462000). Two answers: what
// holds now, for a submitted work too (20261227380600), and the style of a
// work, which a live submission freezes at the value of its moment
// (20261227380700, D-332). The lists give every submission the style of its own
// moment, the withdrawn and returned ones too (20261227479000). With the style of
// a submission comes the version of our printing it was made under (DAN-1684,
// 20261227760000), read in the same statement.
const MINE = "SELECT app.my_citation_style($1::uuid) AS style";
const MINE_SUBMITTED = "SELECT app.my_submitted_citation_style($1::uuid) AS style";
const OF_WORK = "SELECT app.work_citation_style($1) AS style";
const OF_WORK_SUBMITTED = "SELECT app.work_submitted_citation_style($1) AS style";
const MINE_SUBMITTED_VERSION = `${MINE_SUBMITTED}, (SELECT v.print_version
  FROM app.my_submission_print_versions($1::uuid) v WHERE v.holds) AS "printVersion"`;
const OF_WORK_SUBMITTED_VERSION = `${OF_WORK_SUBMITTED}, (SELECT v.print_version
  FROM app.work_submission_print_versions($1) v WHERE v.holds) AS "printVersion"`;
const OF_MY_SUBMISSIONS = `SELECT s.submission_id AS "submissionId", s.citation_style AS style,
    v.print_version AS "printVersion"
  FROM app.my_submission_citation_styles($1::uuid) WITH ORDINALITY AS s (submission_id, citation_style, place)
  LEFT JOIN app.my_submission_print_versions($1::uuid) v ON v.submission_id = s.submission_id
  ORDER BY s.place`;
const OF_WORK_SUBMISSIONS = `SELECT s.assignment_id AS "assignmentId", s.submission_id AS "submissionId",
    s.citation_style AS style, v.print_version AS "printVersion"
  FROM app.work_submission_citation_styles($1) WITH ORDINALITY AS s (assignment_id, submission_id, citation_style, place)
  LEFT JOIN app.work_submission_print_versions($1) v ON v.submission_id = s.submission_id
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
};
export type SubmissionCitationStylesOutcome =
  { readonly status: "ok"; readonly submissions: readonly SubmissionCitationStyle[] } | Refused;

/** The recorded number: 1 and above is a version, 0 is none (20261227760000). */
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
};

function submissionStyle(sql: string, row: StyleRow): SubmissionCitationStyle {
  if (typeof row.submissionId !== "string" || typeof row.style !== "string") {
    throw new Error(`${calledBy(sql)} gave no style`);
  }
  return {
    submissionId: row.submissionId,
    citationStyle: row.style,
    printVersion: printVersionOf(row.printVersion),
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
