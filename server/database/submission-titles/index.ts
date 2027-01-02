// Migration 20270102240000: the titles of the assignment and of the work a
// submission went in under, fixed at the student's click, for its receipt PDF:
// app.my_submission_titles for a student of the assignment,
// app.teacher_submission_titles for a reader of the work. Access and refusals
// are those of ../submission-contents.
import type { SubmissionTitles } from "../../domain/index.ts";
import type { WithActor } from "../index.ts";
import { namesWithheld, withStudent } from "../work-ref/index.ts";

export type SubmissionTitlesPort = {
  /**
   * The titles of one submission: the caller's own, or with `studentId` the one
   * a teacher reads, without the title of the work while names are hidden. Null
   * when none are stored or the submission is not the reader's to see; an ended
   * session or a failed read throws, so a PDF never goes out quietly without them.
   */
  titlesOf(
    token: string,
    assignmentId: string,
    submissionId: string,
    studentId?: string,
  ): Promise<SubmissionTitles | null>;
};

const COLUMNS =
  'submission_id::text AS "submissionId", assignment_title AS "assignmentTitle", work_title AS "workTitle"';
const READ_SQL = `SELECT ${COLUMNS} FROM app.my_submission_titles($1::uuid)`;
const TEACHER_READ_SQL = `SELECT ${COLUMNS} FROM app.teacher_submission_titles($1::uuid, $2::uuid)`;
const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

type Row = { submissionId?: unknown; assignmentTitle?: unknown; workTitle?: unknown };

/** The titles of one row, null for a submission from before them; throws on a value the port cannot vouch for. */
export function submissionTitlesOf(row: Row): SubmissionTitles | null {
  const { assignmentTitle, workTitle } = row;
  if (assignmentTitle === null && workTitle === null) return null;
  if (
    typeof assignmentTitle !== "string" ||
    assignmentTitle === "" ||
    (workTitle !== null && (typeof workTitle !== "string" || workTitle === ""))
  ) {
    throw new Error("Invalid submission titles response");
  }
  return { assignmentTitle, workTitle };
}

export function createSubmissionTitlesPort(withActor: WithActor): SubmissionTitlesPort {
  return {
    async titlesOf(token, assignmentId, submissionId, studentId) {
      if (![assignmentId, studentId ?? assignmentId].every((id) => LOWER_UUID.test(id))) {
        return null;
      }
      const found = (rows: readonly Row[]) => {
        const row = rows.find((candidate) => candidate.submissionId === submissionId);
        return row === undefined ? null : submissionTitlesOf(row);
      };
      try {
        if (studentId === undefined) {
          return await withActor(token, async (tx) =>
            found((await tx.query<Row>(READ_SQL, [assignmentId])).rows),
          );
        }
        return await withStudent(
          withActor,
          token,
          { assignmentId, ref: studentId },
          async (tx, student) => {
            const { rows } = await tx.query<Row>(TEACHER_READ_SQL, [assignmentId, student.id]);
            const titles = found(rows);
            // Read after the titles, as the contents are: a title may name its student.
            return titles !== null && (await namesWithheld(tx, assignmentId))
              ? { ...titles, workTitle: null }
              : titles;
          },
        );
      } catch (error) {
        const code = (error as { code?: unknown } | null)?.code;
        if (code === "ZD401") throw new Error("submission_titles_unauthorized", { cause: error });
        if (code === "ZD403") return null;
        throw error;
      }
    },
  };
}
