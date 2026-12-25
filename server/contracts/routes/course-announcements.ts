import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";
import { CODE_POINT, END } from "./teacher.ts";
import { RequestKeyWithoutConflict } from "./request-key.ts";

// NF-N-OBJAVA-SRV nf-n-objava-srv (Ductus#2064): an announcement of a teacher to the whole course
// or to one seminar group of it. Migration 20261222000000.
//
// Who may comes from the relation, never the role alone (C-23):
//   posting to the whole course  the open holder or an open teacher of the course itself; a teacher
//                                of only a seminar group never posts to the course
//   posting to a group           as above, or an open teacher of that group in the teaching team
//   teacher read                 the holder or any member of the teaching team
//   student read                 an open student member of the course: the announcements to the whole
//                                course and those to the student's own open group; a student who left
//                                the course or the group reads them no longer
// An administrator, a teacher of another course and anyone of another institution read 404.
// An announcement is append-only: a correction is a new announcement that names the one it corrects
// (correctsId) of the same course and the same audience. An announcement never changes the rules of
// an assignment nor what the assistant is told.

export const COURSE_ANNOUNCEMENT_TITLE_MAX = 120;
export const COURSE_ANNOUNCEMENT_BODY_MAX = 4000;
/** A page: the server reads one more to tell whether there is a next one. */
export const COURSE_ANNOUNCEMENTS_PAGE_SIZE = 50;
// 4000 characters of 4 bytes (or a control character escaped to 6 bytes) plus the title, generously.
const MAX_BODY_BYTES = 32_768;

const LowerUuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
/** ISO 8601 UTC (Date.toISOString). */
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });
const nullable = <T extends Parameters<typeof Type.Union>[0][number]>(schema: T) =>
  Type.Union([schema, Type.Null()]);

// A text without NUL and without a lone surrogate (PostgreSQL refuses both); every other refused
// character is the database's 422.
const PLAIN_TEXT = `^(?:${CODE_POINT}|[^\\u0000\\uD800-\\uDFFF])+${END}`;

/** One announcement, as the teaching team and the audience read it. */
export const CourseAnnouncement = closed({
  announcementId: LowerUuid,
  /** The seminar group it is for; null: the whole course. */
  groupId: nullable(LowerUuid),
  title: Type.String({ minLength: 1, maxLength: COURSE_ANNOUNCEMENT_TITLE_MAX }),
  body: Type.String({ minLength: 1, maxLength: COURSE_ANNOUNCEMENT_BODY_MAX }),
  /** The teacher who posted it. */
  authorId: LowerUuid,
  /** The announcement this one corrects (same course and audience); null for an original. */
  correctsId: nullable(LowerUuid),
  createdAt: Instant,
});

/** Newest first, a page of at most 50; nextBefore is the cursor of the next page or null. */
export const CourseAnnouncementsPage = closed({
  courseId: LowerUuid,
  announcements: Type.Array(CourseAnnouncement, { maxItems: COURSE_ANNOUNCEMENTS_PAGE_SIZE }),
  nextBefore: nullable(LowerUuid),
});

export const CourseAnnouncementInput = closed({
  title: Type.String({
    minLength: 1,
    maxLength: COURSE_ANNOUNCEMENT_TITLE_MAX,
    pattern: PLAIN_TEXT,
  }),
  body: Type.String({
    minLength: 1,
    maxLength: COURSE_ANNOUNCEMENT_BODY_MAX,
    pattern: PLAIN_TEXT,
  }),
  /** A seminar group of the course; absent or null: the whole course. */
  groupId: Type.Optional(nullable(LowerUuid)),
  /** An earlier announcement of the same course and audience that this one corrects. */
  correctsId: Type.Optional(nullable(LowerUuid)),
  requestKey: RequestKeyWithoutConflict,
});

const CourseParams = closed({ courseId: Type.String({ minLength: 1 }) });
const PageQuery = closed({ before: Type.Optional(LowerUuid) });

const READ_ERRORS = [
  error(401, "unauthorized"),
  error(403, "forbidden"),
  error(404, "not_found"),
  error(422, "invalid_input"),
  error(503, "unavailable"),
] as const;

const TEACHER_PATH = "/api/v1/teacher/courses/{courseId}/announcements";

export const teacherCourseAnnouncementsPost = defineRoute({
  id: "teacher.course-announcements.post",
  method: "POST",
  path: TEACHER_PATH,
  inventory: "app/api/teacher/courses/[courseId]/announcements/route.ts",
  access: "course_teacher",
  summary:
    "A teacher posts an announcement to the whole course or to one seminar group of it: title (1 to 120 characters) and text (1 to 4000, line breaks allowed), groupId absent or null for the whole course, and optionally correctsId, an earlier announcement of the same course and the same audience that this one corrects. Posting to the whole course needs the open holder or an open teacher of the course itself; posting to a group also lets an open teacher of that group in the teaching team post. An announcement is append-only and cannot be changed or removed: a correction is a new announcement. The current students of the course (or of the group) are told in the application, never the author; announcements never change an assignment's rules nor what the assistant is told. Answers 201 with the announcement. 422 for a text that breaks its limit or holds control or invisible characters, a correction of an unknown announcement or of another audience, and more than 50 announcements in a course in 24 hours. 403 for a member of the course without the right to post there (a student of the course, a teacher of only a seminar group posting to the whole course or to another group) and for a cross-site request. Another's is the same as none: an administrator, a teacher of another course, anyone without a relation to the course, a course of another institution, a group that is not a group of this course, an unknown and a malformed id return 404.",
  request: {
    params: CourseParams,
    contentType: "application/json",
    maxBodyBytes: MAX_BODY_BYTES,
    body: CourseAnnouncementInput,
  },
  responses: [
    {
      status: 201,
      description: "the announcement as posted",
      body: closed({ announcement: CourseAnnouncement }),
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const teacherCourseAnnouncementsGet = defineRoute({
  id: "teacher.course-announcements.get",
  method: "GET",
  path: TEACHER_PATH,
  inventory: "app/api/teacher/courses/[courseId]/announcements/route.ts",
  access: "course_teacher",
  summary:
    "The open holder or any member of the teaching team of the course (a teacher of only a seminar group included) reads every announcement of the course, to the whole course and to each group, newest first, in pages of 50. Start without a cursor; pass nextBefore as before to continue. An administrator, a student, a teacher of another course, a course of another institution, an unknown and a malformed id, and a cursor that is not an announcement of the course return 404; a malformed cursor returns 422; a cross-site request returns 403.",
  request: { params: CourseParams, query: PageQuery },
  responses: [
    {
      status: 200,
      description: "one page of announcements, possibly empty",
      headers: ["cache-control"],
      body: CourseAnnouncementsPage,
    },
  ],
  errors: READ_ERRORS,
});

export const studentCourseAnnouncementsGet = defineRoute({
  id: "student.course-announcements.get",
  method: "GET",
  path: "/api/v1/student/courses/{courseId}/announcements",
  inventory: "app/api/student/courses/[courseId]/announcements/route.ts",
  access: "student_enrolled",
  summary:
    "An open student member of the course reads its announcements, newest first, in pages of 50: those to the whole course and those to the student's own open seminar group, never those to another group. A student who left the course or the group no longer reads them. Start without a cursor; pass nextBefore as before to continue. A teacher, an administrator, another student, a course of another institution, an unknown and a malformed id, and a cursor that is not an announcement of the course return the same 404; a malformed cursor returns 422; a cross-site request returns 403.",
  request: { params: CourseParams, query: PageQuery },
  responses: [
    {
      status: 200,
      description: "one page of announcements, possibly empty",
      headers: ["cache-control"],
      body: CourseAnnouncementsPage,
    },
  ],
  errors: READ_ERRORS,
});

export const courseAnnouncementsRoutes = [
  teacherCourseAnnouncementsPost,
  teacherCourseAnnouncementsGet,
  studentCourseAnnouncementsGet,
] as const;
