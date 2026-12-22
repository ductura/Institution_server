import { readLiveState, submissionOf, type ActorTransaction, type WithActor } from "../index.ts";
import { namesWithheld, withStudent, type ResolvedStudent } from "../work-ref/index.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// All metadata comes from one snapshot. The existing relationships authorize
// both the student of the assignment and the teacher's access to the work.
const SQL = `SELECT s.student_id, w.document_id, s.submitted, s.revision::text AS revision,
         s.requested_minute, s.after_deadline
    FROM app.teacher_submission_state($1::uuid, $2::uuid) p
    JOIN app.assignment_submissions($1::uuid) s
      ON s.student_id = $2::uuid AND s.revision = p.revision
    JOIN app.assignment_works($1::uuid) w USING (student_id)
   WHERE p.state IN ('ceka', 'potvrdeno') AND s.submitted`;

type SubmissionDetail = {
  /** The id the caller may be told, which is not the student's own while the names are withheld. */
  studentId: string;
  revision: number;
  /** Null while the names are withheld. */
  late: boolean | null;
  document: string;
};

export type TeacherSubmissionReader = (
  token: string,
  assignmentId: string,
  studentId: string,
) => Promise<
  | { status: "ok"; body: SubmissionDetail }
  | { status: "unauthenticated" | "not_found" | "unavailable" }
>;

type Outcome = Awaited<ReturnType<TeacherSubmissionReader>>;
const UNAVAILABLE: Outcome = { status: "unavailable" };

async function readDetail(
  tx: ActorTransaction,
  assignmentId: string,
  student: ResolvedStudent,
): Promise<Outcome> {
  const { rows } = await tx.query<Record<string, unknown>>(SQL, [assignmentId, student.id]);
  if (rows.length === 0) return { status: "not_found" };
  const row = rows.length === 1 ? submissionOf(rows[0]!) : null;
  if (
    row === null ||
    row.studentId !== student.id ||
    row.documentId === null ||
    row.revision === null ||
    row.afterDeadline === null
  ) {
    return UNAVAILABLE;
  }

  // This repeats the relationship check and logs the opening. It validates
  // the bytes against the hash of the recorded submission in PostgreSQL.
  const content = await readLiveState(tx, row.documentId, null);
  if (content.status !== "state" || !content.submitted) return UNAVAILABLE;
  return {
    status: "ok",
    body: {
      studentId: student.shownId,
      revision: row.revision,
      late: (await namesWithheld(tx, assignmentId)) ? null : row.afterDeadline,
      document: Buffer.from(content.bytes).toString("utf8"),
    },
  };
}

export function createTeacherSubmissionReader(withActor: WithActor): TeacherSubmissionReader {
  return async (token, assignmentId, studentId) => {
    assignmentId = assignmentId.toLowerCase();
    studentId = studentId.toLowerCase();
    if (!UUID.test(assignmentId) || !UUID.test(studentId)) return { status: "not_found" };

    // One transaction from the reference to the bytes: a reference resolved in
    // another one could name somebody else by the time the work is opened.
    try {
      return await withStudent(withActor, token, { assignmentId, ref: studentId }, (tx, student) =>
        readDetail(tx, assignmentId, student),
      );
    } catch (error) {
      const code = error instanceof Error && "code" in error ? error.code : undefined;
      if (code === "ZD401") return { status: "unauthenticated" };
      if (code === "ZD403") return { status: "not_found" };
      return UNAVAILABLE;
    }
  };
}

// NF-N-IZVOZ-SRV: the rows of the teacher's export of submission states.
export {
  createAssignmentStatusExportReader,
  createCourseStatusExportReader,
  statusExportOf,
  type StatusExportFormat,
  type StatusExportRead,
  type StatusExportReader,
  type StatusExportRow,
} from "./status-export.ts";
