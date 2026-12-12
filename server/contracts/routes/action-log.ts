import { Type, type Static } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";
import { AFTER, Instant, QueryInstant, Seq } from "./ops.ts";

// KONZ-CITANJE-SRV (Ductus#2064): the reads of the action record of the
// operator console (public.action_record of the logs database, KONZ-ZAPIS-SRV),
// one route per reader, each over the reader's own relation (Constitution
// C-23), decided by the main database (app.action_log_scope) and filtered and
// masked by the logs database (public.scoped_action_records):
//
// - ops.action-log.get: an operator, over the operator's own institution;
// - institution.action-log.get: a confirmed administrator of the institution;
//   both: what the staff of the institution did (logins and sessions too) and
//   the jobs of the system, never an action taken as a student;
// - teacher.course-action-log.get: a teacher of the course: what the staff
//   and the system did to the course, its assignments and their works;
// - student.action-log.get: any account about itself: its own logins and
//   sessions, and who else opened or changed its works, account or sessions.
//
// An entry is a code of a closed list, an id or a time: no text of a work, no
// count, no percentage, no mark of suspicion about a person (D-105), and no
// refused attempt of a student (P-4). A read of another's entries (the
// administrator's, the operator's and the teacher's) is itself recorded as
// `log_read`, on the institution or on the course.

/** The most entries a page holds: scoped_action_records' LIMIT. */
export const ACTION_LOG_PAGE = 1000;
/** The longest window of a query: 31 days, exactly 31 allowed. */
export const ACTION_LOG_WINDOW_DAYS = 31;

/** The record's closed lists (server/log/action-record.ts; a test holds them equal). */
export const ACTION_LOG_ACTOR_ROLES = [
  "student",
  "teacher",
  "institution_admin",
  "app_admin",
  "network_engineer",
  "registry_clerk",
  "operator",
] as const;
export const ACTION_LOG_SYSTEM_JOBS = [
  "signing",
  "submission_verdict",
  "reconstruction",
  "chain_check",
  "daily_root",
  "backup",
  "retention",
] as const;
export const ACTION_LOG_ACTIONS = [
  "login_succeeded",
  "logout",
  "session_created",
  "session_expired",
  "session_revoked",
  "access_denied",
  "work_read",
  "sessions_viewed",
  "log_read",
  "app_state_changed",
  "infrastructure_permission_granted",
  "infrastructure_permission_revoked",
  "network_tool_run",
  "job_completed",
  "job_failed",
  "assignment_created",
  "assignment_changed",
  "deadline_changed",
  "criteria_changed",
  "grade_given",
  "grade_changed",
  "submission_returned",
  "exam_mode_enabled",
  "accommodation_approved",
] as const;
export const ACTION_LOG_SUBJECT_KINDS = [
  "none",
  "account",
  "session",
  "institution",
  "work",
  "app_state_change",
  "infrastructure_permission",
  "network_tool_run",
  "assignment",
  "course",
] as const;

const literals = <T extends string>(values: readonly T[]) =>
  Type.Union(values.map((value) => Type.Literal(value)));

const END = "(?![\\s\\S])";
/** A lowercase UUID, as the record stores every id. */
const Id = Type.String({
  pattern: `^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}${END}`,
});
/** A subject: a lowercase UUID, or the whole number of a change of the application state. */
const SubjectId = Type.String({
  pattern: `^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[1-9][0-9]{0,17})${END}`,
});
/** given_name and family_name of identity.person_name (each 1–255). */
const NamePart = Type.String({ minLength: 1, maxLength: 255 });

/**
 * One entry. actorKind account: actorId (null where the view hides another
 * student), actorRole and actorName (only for staff of the reader's own
 * institution, otherwise null); system: systemJob. requestId only in the
 * institution's and the operator's view; sessionId and deviceLabel (the
 * label the server derives for the browser and account from its device
 * cookie, KONZ-UREDJAJ-TRAJNI-SRV, or for a session opened before it from
 * the session, KONZ-UREDJAJ-SRV) there, and in the own view for the
 * reader's own sessions.
 */
export const ActionLogEntry = closed({
  seq: Seq,
  at: Instant,
  actorKind: literals(["account", "system"] as const),
  actorId: Type.Union([Id, Type.Null()]),
  actorRole: Type.Union([literals(ACTION_LOG_ACTOR_ROLES), Type.Null()]),
  actorName: Type.Union([closed({ givenName: NamePart, familyName: NamePart }), Type.Null()]),
  systemJob: Type.Union([literals(ACTION_LOG_SYSTEM_JOBS), Type.Null()]),
  action: literals(ACTION_LOG_ACTIONS),
  subjectKind: literals(ACTION_LOG_SUBJECT_KINDS),
  subjectId: Type.Union([SubjectId, Type.Null()]),
  requestId: Type.Union([Id, Type.Null()]),
  sessionId: Type.Union([Id, Type.Null()]),
  deviceLabel: Type.Union([Id, Type.Null()]),
});
export type ActionLogEntry = Static<typeof ActionLogEntry>;

/** next goes with the length of the page: null when shorter than 1000, a seq when full. */
export const ActionLogPage = Type.Union([
  closed({
    entries: Type.Array(ActionLogEntry, { maxItems: ACTION_LOG_PAGE - 1 }),
    next: Type.Null(),
  }),
  closed({
    entries: Type.Array(ActionLogEntry, { minItems: ACTION_LOG_PAGE, maxItems: ACTION_LOG_PAGE }),
    next: Seq,
  }),
]);
export type ActionLogPage = Static<typeof ActionLogPage>;

const query = closed({
  from: QueryInstant,
  to: QueryInstant,
  after: Type.Optional(Type.String({ pattern: AFTER })),
});

const WINDOW =
  "from and to are UTC instants of the calendar, the window is from inclusive to exclusive, from before to and at most 31 days apart (exactly 31 allowed); after is the seq the page starts after (0 by default), a decimal of 0 to 2^53-1 without a leading zero. A repeated or unknown parameter, or a window outside these bounds, is 422 and reads nothing. Entries come in seq order, at most 1000 a page; next is the seq of the last entry when the page is full, to pass as after, and may then lead to an empty page; null when the page is shorter. An entry the read cannot vouch for makes the whole answer 503, never a shorter page. No count, percentage or mark about a person.";

const page = (description: string) => [{ status: 200 as const, description, body: ActionLogPage }];

export const opsActionLogGet = defineRoute({
  id: "ops.action-log.get",
  method: "GET",
  path: "/api/v1/ops/action-log",
  inventory: "app/api/ops/action-log/route.ts",
  // As ops.events.get: the pipeline (step 3 and step 8) decides who reaches it.
  access: "signed_in",
  summary: `The operator's read of the action record of the operator's own institution: what its staff did (any role but student, logins and sessions included) and the jobs of the system without a subject or on the institution, never an action taken as a student. The read is itself recorded (log_read on the institution). The pipeline decides who reaches it, before the route: 403 forbidden from a network outside the list (step 3), or for an account not on the operator list or without a confirmed second factor (step 8); 401 unauthenticated without a live session; 503 unavailable when step 8 cannot ask. An account the database does not hold as an operator of its institution is 403. ${WINDOW}`,
  request: { query },
  responses: page("a page of entries, possibly none"),
  errors: [
    error(401, "unauthenticated"),
    error(403, "forbidden"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const institutionActionLogGet = defineRoute({
  id: "institution.action-log.get",
  method: "GET",
  path: "/api/v1/institution/action-log",
  inventory: "app/api/institution/action-log/route.ts",
  access: "signed_in",
  summary: `A confirmed administrator's read of the action record of the own institution: what its staff did (any role but student, logins and sessions included) and the jobs of the system without a subject or on the institution, never an action taken as a student and never the text of a work. The read is itself recorded (log_read on the institution). 401 without a live session, 403 for an account that is not a confirmed administrator. ${WINDOW}`,
  request: { query },
  responses: page("a page of entries, possibly none"),
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const teacherCourseActionLogGet = defineRoute({
  id: "teacher.course-action-log.get",
  method: "GET",
  path: "/api/v1/teacher/courses/{courseId}/action-log",
  inventory: "app/api/teacher/courses/[courseId]/action-log/route.ts",
  access: "signed_in",
  summary: `A teacher's read of the action record of a course the teacher teaches: what the staff and the system did to the course, its assignments and their works. No action taken as a student, no refusal, no request or session id. The read is itself recorded (log_read on the course). 401 without a live session; a course of another institution, one the caller does not teach, and one that does not exist are the same 404. ${WINDOW}`,
  request: { params: closed({ courseId: Id }), query },
  responses: page("a page of entries, possibly none"),
  errors: [
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const studentActionLogGet = defineRoute({
  id: "student.action-log.get",
  method: "GET",
  path: "/api/v1/student/action-log",
  inventory: "app/api/student/action-log/route.ts",
  access: "signed_in",
  summary: `An account's read of the action record about itself: its own logins and sessions (with their session ids), and what another account or the system did to its account, its sessions or its works (who opened a work, who changed it), refusals left out. Another student is never identified (actorId null, no name); staff of the own institution are named. No request id. Reading one's own entries is not recorded. 401 without a live session. ${WINDOW}`,
  request: { query },
  responses: page("a page of entries, possibly none"),
  errors: [error(401, "unauthorized"), error(422, "invalid_input"), error(503, "unavailable")],
});

// PRAVO-ZAPISNIK-IZVADAK (Ductus#2071; Design Studio's legal review 11. 12.
// 2026.): the administrator's extract of the same view as a file, for the
// institution's own records (an inquiry, an incident, a request of a person).
// It reads the pages of institution.action-log.get one after another and
// writes them as one CSV; no new database function, no new right.

/** The most entries one extract holds; a window with more is 422 too_large. */
export const ACTION_LOG_EXPORT_MAX = 50_000;

/** The columns of the extract, in order: the fields of an entry, the name split in two. */
export const ACTION_LOG_EXPORT_COLUMNS = [
  "seq",
  "at",
  "actorKind",
  "actorId",
  "actorRole",
  "actorGivenName",
  "actorFamilyName",
  "systemJob",
  "action",
  "subjectKind",
  "subjectId",
  "requestId",
  "sessionId",
  "deviceLabel",
] as const;

export const institutionActionLogExportGet = defineRoute({
  id: "institution.action-log-export.get",
  method: "GET",
  path: "/api/v1/institution/action-log/export",
  inventory: "app/api/institution/action-log/export/route.ts",
  access: "signed_in",
  summary: `A confirmed administrator's extract of the action record of the own institution as one CSV file: every entry institution.action-log.get gives for the window, in seq order, the same entries and the same masking (never an action taken as a student, never the text of a work). format=csv is text/csv; charset=utf-8 (RFC 4180, CRLF, UTF-8 byte order mark, ; as the separator); the header row names the columns ${ACTION_LOG_EXPORT_COLUMNS.join(", ")}; codes stay the codes of the contract, an empty cell is null, and a cell a spreadsheet would read as a formula (= + - @, a tab or a carriage return first) starts with an apostrophe. Content-Disposition names the file zapisnik-radnji-<from day>-<to day>.csv. The extract is recorded once as log_read on the institution. 401 without a live session, 403 for an account that is not a confirmed administrator and for a read that is not same-origin. from and to are UTC instants of the calendar, the window is from inclusive to exclusive, from before to and at most 31 days apart (exactly 31 allowed); format is required and only csv; a repeated or unknown parameter, or a window outside these bounds, is 422 invalid_input and reads nothing. A window with more than ${ACTION_LOG_EXPORT_MAX} entries is 422 too_large, to be asked again with a shorter window. An entry the read cannot vouch for makes the whole answer 503, never a shorter file. No count, percentage or mark about a person.`,
  request: {
    query: closed({ from: QueryInstant, to: QueryInstant, format: Type.Literal("csv") }),
  },
  responses: [
    {
      status: 200,
      description: "the CSV bytes of the extract, possibly only the header row",
      contentType: "text/csv",
      headers: ["content-disposition", "cache-control"],
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(422, "invalid_input"),
    error(422, "too_large"),
    error(503, "unavailable"),
  ],
});

export const actionLogRoutes = [
  opsActionLogGet,
  institutionActionLogGet,
  teacherCourseActionLogGet,
  studentActionLogGet,
  institutionActionLogExportGet,
] as const;
