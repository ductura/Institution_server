// The port the documents of the Merlin package are read from (SRV-1109): one
// app.fast_path_works call under withActor (migration 20261027200000), the
// read the teacher's fast path uses. The database decides who gets rows (the
// teacher of the assignment, C-23; anyone else the same empty set), names the
// students with their name pair, gives the text checkpoint at the revision the
// teacher's window holds (for a submitted work the submitted revision) and
// writes the teacher's opening of every returned text to the access log in
// the same transaction. Nothing else is written. A row this reader cannot
// vouch for throws, so the caller answers 503 and never a partial roster.
// Rows become camelCase only here (docs/CODE_STYLE.md §9).
import { tableLinesOf, type PrintedStyleId, type TableLines } from "../../domain/index.ts";
import type { WithActor } from "../index.ts";
import {
  readSubmittedRevisionStyles,
  type PrintVersion,
  type SubmittedRevisionStyle,
} from "../settings/index.ts";
import { printedStyleOf } from "../work-export/index.ts";
import { namesWithheld, shownStudentIds } from "../work-ref/index.ts";

export type SubmittedWorkSource = {
  readonly studentId: string;
  /** What a file name or an order may be built from: a label while names are withheld. */
  readonly shownId: string;
  /** Both null when the account has no name pair, never a stand-in. */
  readonly givenName: string | null;
  readonly familyName: string | null;
  /** Null without a work or a record. */
  readonly work: {
    readonly documentId: string;
    readonly submitted: boolean;
    readonly revision: number;
    /** The JCS text of the document at that revision. */
    readonly body: string;
    /**
     * The submission the text is of: its minute, as in the list of the submissions, and the style
     * its citations print in (DAN-1678). Null when this revision is not the submitted one now.
     */
    readonly submission: {
      readonly requestedMinute: string;
      readonly citationStyle: PrintedStyleId;
      /** The version of our printing it was made under (DAN-1684); null when none is known. */
      readonly printVersion: PrintVersion;
      /**
       * The lines its tables have by the faculty's rules it was submitted under. While the names are
       * withheld always the grid: other lines would tell the programme of a student.
       */
      readonly tableLines: TableLines;
    } | null;
  } | null;
};

export type SubmittedWorksOutcome =
  | {
      readonly status: "read";
      readonly students: readonly SubmittedWorkSource[];
      /** The names are withheld: nothing that tells the students apart may leave with a work. */
      readonly withheld: boolean;
    }
  | { readonly status: "unauthorized" };

export type SubmittedWorksReader = (
  token: string,
  assignmentId: string,
) => Promise<SubmittedWorksOutcome>;

// ANON-OCJENJIVANJE-SRV: while the assignment is graded anonymously
// (collaboration.anonymous_grading_hides, 20261226150000) the names are null, as for an
// account without a name pair, so every reader below already handles them.
const SQL =
  "SELECT w.student_id::text AS student_id, " +
  "CASE WHEN m.hidden THEN NULL ELSE w.given_name END AS given_name, " +
  "CASE WHEN m.hidden THEN NULL ELSE w.family_name END AS family_name, " +
  "w.document_id, w.submitted, w.revision::text AS revision, w.body " +
  "FROM app.fast_path_works($1::uuid) w " +
  "CROSS JOIN (SELECT collaboration.anonymous_grading_hides($1::uuid) AS hidden) m";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const REVISION = /^[0-9]{1,15}$/u;
const NAME_MAX = 255;
const NO_NAMES = { givenName: null, familyName: null };

type Row = Record<string, unknown>;

function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

const isName = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && [...value].length <= NAME_MAX;

/** One row as a source, or throws: an answer for the whole roster. */
export function sourceOf(row: Row): Omit<SubmittedWorkSource, "shownId"> {
  const { student_id: studentId, given_name: givenName, family_name: familyName } = row;
  if (typeof studentId !== "string" || !UUID.test(studentId)) throw new Error("invalid work row");
  const named = isName(givenName) && isName(familyName);
  if (!named && (givenName !== null || familyName !== null)) throw new Error("invalid work row");
  const names = {
    studentId,
    givenName: named ? givenName : null,
    familyName: named ? familyName : null,
  };
  if (row.document_id === null) {
    if (row.submitted !== null || row.revision !== null || row.body !== null) {
      throw new Error("invalid work row");
    }
    return { ...names, work: null };
  }
  if (
    typeof row.document_id !== "string" ||
    typeof row.submitted !== "boolean" ||
    typeof row.revision !== "string" ||
    !REVISION.test(row.revision) ||
    typeof row.body !== "string"
  ) {
    throw new Error("invalid work row");
  }
  return {
    ...names,
    work: {
      documentId: row.document_id,
      submitted: row.submitted,
      revision: Number(row.revision),
      body: row.body,
      submission: null,
    },
  };
}

function submissionOf(read: SubmittedRevisionStyle | undefined, withheld: boolean) {
  if (read === undefined) return null;
  const { requestedMinute, citationStyle, printVersion, profileId } = read;
  const tableLines: TableLines = withheld || profileId === null ? "grid" : tableLinesOf(profileId);
  return {
    requestedMinute,
    citationStyle: printedStyleOf(citationStyle),
    printVersion,
    tableLines,
  };
}

export function createSubmittedWorksReader(withActor: WithActor): SubmittedWorksReader {
  return async (token, assignmentId) => {
    try {
      return await withActor(token, async (tx) => {
        const read = (await tx.query<Row>(SQL, [assignmentId])).rows.map(sourceOf);
        const ids = read.map((s) => s.studentId);
        if (new Set(ids).size !== ids.length) throw new Error("duplicate work row");
        // After the texts, so a submission made in between shows as another revision or minute.
        const styles = await readSubmittedRevisionStyles(
          tx,
          assignmentId,
          read.flatMap(({ studentId, work }) => (work?.submitted ? [{ studentId, ...work }] : [])),
        );
        const shown = await shownStudentIds(tx, assignmentId, ids);
        // Asked last, so the answer holds for everything read above.
        const withheld = await namesWithheld(tx, assignmentId);
        const students = read.map((s) => {
          const shownId = shown.get(s.studentId);
          // A change of the setting between the reads ends this one; the next answers.
          if (shownId === undefined || (withheld && shownId === s.studentId)) {
            throw new Error("work row without a shown id");
          }
          return {
            ...s,
            ...(withheld ? NO_NAMES : {}),
            shownId,
            work: s.work && {
              ...s.work,
              submission: submissionOf(styles.get(s.studentId), withheld),
            },
          };
        });
        return { status: "read", students, withheld };
      });
    } catch (error) {
      if (codeOf(error) === "ZD401") return { status: "unauthorized" };
      throw error;
    }
  };
}
