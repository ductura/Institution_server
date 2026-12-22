// NF-N-OBJAVA-SRV nf-n-objava-srv (Ductus#2064): migration 20261222000000. An announcement of a
// teacher to the whole course or to one seminar group of it, and the two reads of it.
//
// The database decides who may (C-23): institution.post_course_announcement,
// institution.teacher_course_announcements and institution.student_course_announcements. The port
// serves one side at a time. Refusals are outcomes, never thrown: ZD401 unauthorized, ZD403
// forbidden, ZD404 not_found, ZD422 invalid_input. Any other error, and an answer that is not what
// the database promises, is thrown. A page is 50 announcements: the database gives at most 51, the
// 51st only tells there is more (nextBefore is the id of the 50th).
import type { ActorTransaction, WithActor } from "../index.ts";

export const COURSE_ANNOUNCEMENTS_PAGE = 50;

export type CourseAnnouncementRow = {
  readonly announcementId: string;
  readonly groupId: string | null;
  readonly title: string;
  readonly body: string;
  readonly authorId: string;
  readonly correctsId: string | null;
  readonly createdAt: string;
};

export type CourseAnnouncementsPageRead = {
  readonly courseId: string;
  readonly announcements: readonly CourseAnnouncementRow[];
  readonly nextBefore: string | null;
};

export type CourseAnnouncementDraft = {
  readonly title: string;
  readonly body: string;
  readonly groupId: string | null;
  readonly correctsId: string | null;
  /** ARH-S9b: the key of one press of the button, in lower case; absent means a new request. */
  readonly requestKey?: string;
};

export type Refusal = {
  readonly status: "unauthorized" | "forbidden" | "not_found" | "invalid_input";
};
export type CourseAnnouncementsResult =
  { readonly status: "read"; readonly page: CourseAnnouncementsPageRead } | Refusal;
export type CourseAnnouncementPostResult =
  { readonly status: "created"; readonly announcement: CourseAnnouncementRow } | Refusal;

export type CourseAnnouncementsPort = {
  /** Posts an announcement and reads the created row back in the same transaction. */
  post(
    token: string,
    courseId: string,
    draft: CourseAnnouncementDraft,
  ): Promise<CourseAnnouncementPostResult>;
  /** Every announcement of the course for its teaching team; anyone else not_found. */
  readAsTeacher(
    token: string,
    courseId: string,
    before: string | null,
  ): Promise<CourseAnnouncementsResult>;
  /** The announcements an open student of the course may read; anyone else not_found. */
  readAsStudent(
    token: string,
    courseId: string,
    before: string | null,
  ): Promise<CourseAnnouncementsResult>;
};

const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const POST_SQL =
  "SELECT institution.post_course_announcement($1::uuid, $2::uuid, $3::text, $4::text, $5::uuid) AS id";
const POST_WITH_KEY_SQL = `SELECT institution.post_course_announcement_with_key(
  $1::uuid, $2::uuid, $3::uuid, $4::text, $5::text, $6::uuid) AS id`;
const COLUMNS = `id, group_id AS "groupId", title, body, author_id AS "authorId",
  corrects_id AS "correctsId", created_at AS "createdAt"`;
const TEACHER_SQL = `SELECT ${COLUMNS} FROM institution.teacher_course_announcements($1::uuid, $2::uuid)`;
const STUDENT_SQL = `SELECT ${COLUMNS} FROM institution.student_course_announcements($1::uuid, $2::uuid)`;

type Row = Readonly<Record<string, unknown>>;
type Tx = ActorTransaction;

const invalid = () => new Error("Invalid course announcement response");

// An escaped NUL (22P05) or a lone surrogate (22P02) in a text: PostgreSQL refuses both.
const INPUT_REFUSALS = new Set(["22P05", "22P02"]);

function refusalOf(error: unknown, writing: boolean): Refusal | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "ZD401") return { status: "unauthorized" };
  if (code === "ZD403") return { status: "forbidden" };
  if (code === "ZD404") return { status: "not_found" };
  // ZD409 is only the request key with other content; the route declares no 409.
  if (code === "ZD422" || code === "ZD409") return { status: "invalid_input" };
  if (writing && typeof code === "string" && INPUT_REFUSALS.has(code)) {
    return { status: "invalid_input" };
  }
  return undefined;
}

const idOrNull = (value: unknown): string | null => {
  if (value === null) return null;
  if (typeof value !== "string" || !LOWER_UUID.test(value)) throw invalid();
  return value;
};

function announcementOf(row: Row): CourseAnnouncementRow {
  const at = row.createdAt;
  const created = at instanceof Date ? at : typeof at === "string" ? new Date(at) : undefined;
  const id = idOrNull(row.id);
  if (
    id === null ||
    typeof row.title !== "string" ||
    typeof row.body !== "string" ||
    created === undefined ||
    !Number.isFinite(created.getTime())
  ) {
    throw invalid();
  }
  const authorId = idOrNull(row.authorId);
  if (authorId === null) throw invalid();
  return {
    announcementId: id,
    groupId: idOrNull(row.groupId ?? null),
    title: row.title,
    body: row.body,
    authorId,
    correctsId: idOrNull(row.correctsId ?? null),
    createdAt: created.toISOString(),
  };
}

async function pageOf(
  tx: Tx,
  sql: string,
  courseId: string,
  before: string | null,
): Promise<{ announcements: CourseAnnouncementRow[]; nextBefore: string | null }> {
  const { rows } = await tx.query<Row>(sql, [courseId, before]);
  if (rows.length > COURSE_ANNOUNCEMENTS_PAGE + 1) throw invalid();
  const all = rows.map(announcementOf);
  const announcements = all.slice(0, COURSE_ANNOUNCEMENTS_PAGE);
  const nextBefore =
    all.length > announcements.length ? (announcements.at(-1)?.announcementId ?? null) : null;
  return { announcements, nextBefore };
}

export function createCourseAnnouncementsPort(withActor: WithActor): CourseAnnouncementsPort {
  const read = async (
    token: string,
    courseId: string,
    before: string | null,
    sql: string,
  ): Promise<CourseAnnouncementsResult> => {
    if (!LOWER_UUID.test(courseId) || (before !== null && !LOWER_UUID.test(before))) {
      return { status: "not_found" };
    }
    try {
      const page = await withActor(token, (tx) => pageOf(tx, sql, courseId, before));
      return { status: "read", page: { courseId, ...page } };
    } catch (error) {
      const refusal = refusalOf(error, false);
      if (refusal !== undefined) return refusal;
      throw error;
    }
  };
  return {
    readAsTeacher: (token, courseId, before) => read(token, courseId, before, TEACHER_SQL),
    readAsStudent: (token, courseId, before) => read(token, courseId, before, STUDENT_SQL),
    async post(token, courseId, draft) {
      if (
        !LOWER_UUID.test(courseId) ||
        (draft.groupId !== null && !LOWER_UUID.test(draft.groupId))
      ) {
        return { status: "not_found" };
      }
      if (draft.correctsId !== null && !LOWER_UUID.test(draft.correctsId)) {
        return { status: "invalid_input" };
      }
      try {
        const announcement = await withActor(token, async (tx) => {
          const content = [draft.groupId, draft.title, draft.body, draft.correctsId];
          const { rows } =
            draft.requestKey === undefined
              ? await tx.query<Row>(POST_SQL, [courseId, ...content])
              : await tx.query<Row>(POST_WITH_KEY_SQL, [courseId, draft.requestKey, ...content]);
          const id = rows.length === 1 ? rows[0]?.id : undefined;
          if (typeof id !== "string" || !LOWER_UUID.test(id)) throw invalid();
          // Read back with the teacher's rule. A row just written is on the first page; the one of a
          // repeated request may be further back.
          let before: string | null = null;
          do {
            const page = await pageOf(tx, TEACHER_SQL, courseId, before);
            const stored = page.announcements.find((a) => a.announcementId === id);
            if (stored !== undefined) return stored;
            before = page.nextBefore;
          } while (before !== null && draft.requestKey !== undefined);
          throw invalid();
        });
        return { status: "created", announcement };
      } catch (error) {
        const refusal = refusalOf(error, true);
        if (refusal !== undefined) return refusal;
        throw error;
      }
    },
  };
}
