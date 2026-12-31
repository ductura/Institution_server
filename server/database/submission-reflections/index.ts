// EF-14: migration 20261231170000. A student's reflection on one submission, with the comment threads it
// answers: app.my_submission_reflections and app.add_submission_reflection for a student of the assignment,
// app.teacher_submission_reflections for a reader of the work. Who asks comes only from the session token. A
// refusal (ZD403) is not_found, the same as for an assignment or a submission that does not exist; ZD409 is
// conflict (the submission has a reflection, or the request key was used with other content), ZD422
// invalid_input. A row the port cannot vouch for throws, so the route answers 503 and nothing is stored.
import type { WithActor } from "../index.ts";
import { withStudent } from "../work-ref/index.ts";

export type SubmissionReflection = {
  readonly attempt: number;
  readonly revision: number;
  readonly text: string;
  readonly threadIds: readonly string[];
};
export type SubmissionReflectionInput = {
  /** Lowercase. */
  readonly submissionId: string;
  readonly text: string;
  /** Lowercase. */
  readonly threadIds: readonly string[];
  readonly requestKey?: string;
};
type Refusal = { readonly status: "unauthorized" | "not_found" };
export type SubmissionReflectionsRead =
  { readonly status: "read"; readonly reflections: readonly SubmissionReflection[] } | Refusal;
export type SubmissionReflectionAdd =
  | { readonly status: "added"; readonly reflection: SubmissionReflection }
  | Refusal
  | { readonly status: "conflict" | "invalid_input" };

export type SubmissionReflectionsPort = {
  /** On the caller's own submissions, withdrawn ones too; a team's for its current members. */
  read(token: string, assignmentId: string): Promise<SubmissionReflectionsRead>;
  add(
    token: string,
    assignmentId: string,
    input: SubmissionReflectionInput,
  ): Promise<SubmissionReflectionAdd>;
  /** On one student's submissions that are not withdrawn. */
  readAsTeacher(
    token: string,
    assignmentId: string,
    studentId: string,
  ): Promise<SubmissionReflectionsRead>;
};

const COLUMNS = 'attempt, revision::text AS revision, text, thread_ids::text[] AS "threadIds"';
const READ_SQL = `SELECT ${COLUMNS} FROM app.my_submission_reflections($1::uuid)`;
const TEACHER_READ_SQL = `SELECT ${COLUMNS} FROM app.teacher_submission_reflections($1::uuid, $2::uuid)`;
const ADD_SQL = `SELECT ${COLUMNS}
  FROM app.add_submission_reflection($1::uuid, $2::uuid, $3::text, $4::uuid[], $5::uuid)`;
const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

const isId = (value: unknown): value is string =>
  typeof value === "string" && LOWER_UUID.test(value);
const REFUSALS = new Map<unknown, "unauthorized" | "not_found">([
  ["ZD401", "unauthorized"],
  ["ZD403", "not_found"],
]);
const codeOf = (error: unknown) => (error as { code?: unknown } | null)?.code;

function reflectionOf(row: Record<string, unknown>): SubmissionReflection {
  const attempt = Number(row.attempt);
  const revision = Number(row.revision);
  const { text, threadIds } = row;
  if (
    !Number.isSafeInteger(attempt) ||
    attempt < 1 ||
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    typeof text !== "string" ||
    !Array.isArray(threadIds) ||
    !threadIds.every(isId)
  ) {
    throw new Error("Invalid submission reflection response");
  }
  return { attempt, revision, text, threadIds };
}

export function createSubmissionReflectionsPort(withActor: WithActor): SubmissionReflectionsPort {
  const refused = async <T>(run: () => Promise<T>): Promise<T | Refusal> => {
    try {
      return await run();
    } catch (error) {
      const status = REFUSALS.get(codeOf(error));
      if (status === undefined) throw error;
      return { status };
    }
  };
  return {
    async read(token, assignmentId) {
      if (!isId(assignmentId)) return { status: "not_found" };
      return refused(() =>
        withActor(token, async (tx) => {
          const { rows } = await tx.query<Record<string, unknown>>(READ_SQL, [assignmentId]);
          return { status: "read" as const, reflections: rows.map(reflectionOf) };
        }),
      );
    },
    async readAsTeacher(token, assignmentId, studentId) {
      if (!isId(assignmentId) || !isId(studentId)) return { status: "not_found" };
      return refused(() =>
        withStudent(withActor, token, { assignmentId, ref: studentId }, async (tx, student) => {
          const { rows } = await tx.query<Record<string, unknown>>(TEACHER_READ_SQL, [
            assignmentId,
            student.id,
          ]);
          return { status: "read" as const, reflections: rows.map(reflectionOf) };
        }),
      );
    },
    async add(token, assignmentId, { submissionId, text, threadIds, requestKey }) {
      if (!isId(assignmentId)) return { status: "not_found" };
      try {
        return await refused(() =>
          withActor(token, async (tx) => {
            const { rows } = await tx.query<Record<string, unknown>>(ADD_SQL, [
              assignmentId,
              submissionId,
              text,
              threadIds,
              requestKey ?? null,
            ]);
            const row = rows[0];
            // Inside the transaction, so an answer that cannot be confirmed stores nothing.
            if (rows.length !== 1 || row?.text !== text) {
              throw new Error("Unconfirmed submission reflection");
            }
            return { status: "added" as const, reflection: reflectionOf(row) };
          }),
        );
      } catch (error) {
        const code = codeOf(error);
        if (code === "ZD409") return { status: "conflict" };
        if (code === "ZD422") return { status: "invalid_input" };
        throw error;
      }
    },
  };
}
