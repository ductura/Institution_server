// IDE-F4-SRV-MENTOR-ZBIRKA (idea 15, Ductus#2074 c.7784064748): the frequent questions to the
// mentor of a course with their answers, written by the teaching team and read by the students of
// the course next to a paragraph. Functions of the migration *_course_mentor_faq.sql (BLOK
// Ductus#2074 c.7854274313, the Server's lane).
//
// The database decides who may (C-23): institution.post_course_mentor_faq,
// update_course_mentor_faq, remove_course_mentor_faq, teacher_course_mentor_faq and
// student_course_mentor_faq. The text is the teacher's own: nothing of a student's work or comment is
// stored with it. Refusals are outcomes, never thrown: ZD401 unauthorized, ZD403 forbidden, ZD404
// not_found, ZD422 invalid_input. Any other error, and an answer that is not what the database
// promises, is thrown. A course has at most 200 entries that are not removed.
import type { ActorTransaction, WithActor } from "../index.ts";

export const COURSE_MENTOR_FAQ_MAX = 200;

export type CourseMentorFaqEntry = {
  readonly faqId: string;
  readonly question: string;
  readonly answer: string;
  readonly authorId: string;
  readonly createdAt: string;
  readonly updatedAt: string | null;
};

/** What a student reads: no author, no time of writing. */
export type StudentCourseMentorFaqEntry = {
  readonly faqId: string;
  readonly question: string;
  readonly answer: string;
  readonly updatedAt: string | null;
};

export type CourseMentorFaqDraft = { readonly question: string; readonly answer: string };

export type CourseMentorFaqRefusal = {
  readonly status: "unauthorized" | "forbidden" | "not_found" | "invalid_input";
};
export type CourseMentorFaqTeacherResult =
  | {
      readonly status: "read";
      readonly list: {
        readonly courseId: string;
        readonly entries: readonly CourseMentorFaqEntry[];
      };
    }
  | CourseMentorFaqRefusal;
export type CourseMentorFaqStudentResult =
  | {
      readonly status: "read";
      readonly list: {
        readonly courseId: string;
        readonly entries: readonly StudentCourseMentorFaqEntry[];
      };
    }
  | CourseMentorFaqRefusal;
export type CourseMentorFaqWriteResult =
  { readonly status: "written"; readonly entry: CourseMentorFaqEntry } | CourseMentorFaqRefusal;
export type CourseMentorFaqRemoveResult = { readonly status: "removed" } | CourseMentorFaqRefusal;

export type CourseMentorFaqPort = {
  /** Every entry of the course that is not removed, oldest first, for its teaching team. */
  readAsTeacher(token: string, courseId: string): Promise<CourseMentorFaqTeacherResult>;
  /** The same entries for an open student of the course, without author and time of writing. */
  readAsStudent(token: string, courseId: string): Promise<CourseMentorFaqStudentResult>;
  /** Writes a new entry and reads it back in the same transaction. */
  post(
    token: string,
    courseId: string,
    draft: CourseMentorFaqDraft,
  ): Promise<CourseMentorFaqWriteResult>;
  /** Changes an entry of the course and reads it back in the same transaction. */
  update(
    token: string,
    courseId: string,
    faqId: string,
    draft: CourseMentorFaqDraft,
  ): Promise<CourseMentorFaqWriteResult>;
  /** Marks an entry of the course removed; it is no longer read. */
  remove(token: string, courseId: string, faqId: string): Promise<CourseMentorFaqRemoveResult>;
};

const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const POST_SQL = "SELECT institution.post_course_mentor_faq($1::uuid, $2::text, $3::text) AS id";
const UPDATE_SQL =
  "SELECT institution.update_course_mentor_faq($1::uuid, $2::uuid, $3::text, $4::text)";
const REMOVE_SQL = "SELECT institution.remove_course_mentor_faq($1::uuid, $2::uuid)";
const TEACHER_SQL = `SELECT id, question, answer, author_id AS "authorId", created_at AS "createdAt",
  updated_at AS "updatedAt" FROM institution.teacher_course_mentor_faq($1::uuid)`;
const STUDENT_SQL = `SELECT id, question, answer, updated_at AS "updatedAt"
  FROM institution.student_course_mentor_faq($1::uuid)`;

type Row = Readonly<Record<string, unknown>>;
type Tx = ActorTransaction;

const invalid = () => new Error("Invalid course mentor FAQ response");

// An escaped NUL (22P05) or a lone surrogate (22P02) in a text: PostgreSQL refuses both.
const INPUT_REFUSALS = new Set(["22P05", "22P02"]);

function refusalOf(error: unknown, writing: boolean): CourseMentorFaqRefusal | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "ZD401") return { status: "unauthorized" };
  if (code === "ZD403") return { status: "forbidden" };
  if (code === "ZD404") return { status: "not_found" };
  if (code === "ZD422") return { status: "invalid_input" };
  if (writing && typeof code === "string" && INPUT_REFUSALS.has(code)) {
    return { status: "invalid_input" };
  }
  return undefined;
}

function idOf(value: unknown): string {
  if (typeof value !== "string" || !LOWER_UUID.test(value)) throw invalid();
  return value;
}

function instantOf(value: unknown): string {
  const at =
    value instanceof Date ? value : typeof value === "string" ? new Date(value) : undefined;
  if (at === undefined || !Number.isFinite(at.getTime())) throw invalid();
  return at.toISOString();
}

const instantOrNull = (value: unknown): string | null =>
  value === null || value === undefined ? null : instantOf(value);

function textOf(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) throw invalid();
  return value;
}

function teacherEntryOf(row: Row): CourseMentorFaqEntry {
  return {
    faqId: idOf(row.id),
    question: textOf(row.question),
    answer: textOf(row.answer),
    authorId: idOf(row.authorId),
    createdAt: instantOf(row.createdAt),
    updatedAt: instantOrNull(row.updatedAt),
  };
}

function studentEntryOf(row: Row): StudentCourseMentorFaqEntry {
  return {
    faqId: idOf(row.id),
    question: textOf(row.question),
    answer: textOf(row.answer),
    updatedAt: instantOrNull(row.updatedAt),
  };
}

async function rowsOf(tx: Tx, sql: string, courseId: string): Promise<readonly Row[]> {
  const { rows } = await tx.query<Row>(sql, [courseId]);
  if (rows.length > COURSE_MENTOR_FAQ_MAX) throw invalid();
  return rows;
}

/** The entry just written, read back with the teacher's rule. */
async function readBack(tx: Tx, courseId: string, faqId: string): Promise<CourseMentorFaqEntry> {
  const entry = (await rowsOf(tx, TEACHER_SQL, courseId))
    .map(teacherEntryOf)
    .find((e) => e.faqId === faqId);
  if (entry === undefined) throw invalid();
  return entry;
}

export function createCourseMentorFaqPort(withActor: WithActor): CourseMentorFaqPort {
  async function run<T>(
    writing: boolean,
    token: string,
    work: (tx: Tx) => Promise<T>,
  ): Promise<T | CourseMentorFaqRefusal> {
    try {
      return await withActor(token, work);
    } catch (error) {
      const refusal = refusalOf(error, writing);
      if (refusal !== undefined) return refusal;
      throw error;
    }
  }
  const ids = (...values: string[]) => values.every((v) => LOWER_UUID.test(v));

  return {
    async readAsTeacher(token, courseId) {
      if (!ids(courseId)) return { status: "not_found" };
      return run(false, token, async (tx) => ({
        status: "read" as const,
        list: { courseId, entries: (await rowsOf(tx, TEACHER_SQL, courseId)).map(teacherEntryOf) },
      }));
    },
    async readAsStudent(token, courseId) {
      if (!ids(courseId)) return { status: "not_found" };
      return run(false, token, async (tx) => ({
        status: "read" as const,
        list: { courseId, entries: (await rowsOf(tx, STUDENT_SQL, courseId)).map(studentEntryOf) },
      }));
    },
    async post(token, courseId, draft) {
      if (!ids(courseId)) return { status: "not_found" };
      return run(true, token, async (tx) => {
        const { rows } = await tx.query<Row>(POST_SQL, [courseId, draft.question, draft.answer]);
        if (rows.length !== 1) throw invalid();
        const entry = await readBack(tx, courseId, idOf(rows[0]?.id));
        return { status: "written" as const, entry };
      });
    },
    async update(token, courseId, faqId, draft) {
      if (!ids(courseId, faqId)) return { status: "not_found" };
      return run(true, token, async (tx) => {
        await tx.query(UPDATE_SQL, [courseId, faqId, draft.question, draft.answer]);
        return { status: "written" as const, entry: await readBack(tx, courseId, faqId) };
      });
    },
    async remove(token, courseId, faqId) {
      if (!ids(courseId, faqId)) return { status: "not_found" };
      return run(true, token, async (tx) => {
        await tx.query(REMOVE_SQL, [courseId, faqId]);
        return { status: "removed" as const };
      });
    },
  };
}
