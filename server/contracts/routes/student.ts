import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { ProfileTools } from "./assignments.ts";
import { SignedSubmissionReceipt, SignedSubmissionReceiptV4 } from "./evidence.ts";
import { RequestKeyWithConflict, RequestKeyWithoutConflict } from "./request-key.ts";
import { ConfirmationCode, DocumentKind, WorkKind, MUTATION_GUARD } from "./shared.ts";
import { CODE_POINT, END, Name, StudentSubmissionState } from "./teacher.ts";

export { StudentSubmissionState };

// Literal port of Ductus 078c780 src/components/student/my-assignments-read.ts
// (#711, "Moji zadaci"): Ductus reads it in a server component, so the route
// is born here (SERVER_SOURCES). MyAssignmentsRead maps onto the wire as
// ready -> 200 {courses}, signedOut -> 401 unauthorized, unavailable -> 503.
// The list is never partial: a row that is not what the query returns makes
// the whole answer 503.

const Uuid = Type.String({
  pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
});

/** ISO 8601 UTC (Date.toISOString); Ductus accepts only UTC years 1000 to 9999 (validInstant). */
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });

// SRV-02 (Ductus#2028 c.7008147932, answer A-3): what "Moji zadaci" shows of a
// course and an assignment. Each new member is optional on the wire, because
// API v1 takes only optional new response fields (server/contracts/breaking.ts);
// a server of @ductura/contracts 3.0.0 sends every one of them.
const Person = { id: Uuid, givenName: Name, familyName: Name };
/** A teacher of the course: its holder, or a collaborator (another teacher of the course team). */
const CourseTeacher = closed({
  ...Person,
  role: Type.Union([Type.Literal("holder"), Type.Literal("collaborator")]),
});
/** A seminar group of the course the caller is in now. */
const MyGroup = closed({ id: Uuid, name: Type.String({ minLength: 1 }) });
const WorkType = Type.Union(
  [
    ...["short_paper", "essay", "seminar_paper", "bachelor_thesis", "master_thesis"],
    ...["specialist_thesis", "doctoral_thesis"],
  ].map((value) => Type.Literal(value)),
);

const MyAssignment = closed({
  id: Uuid,
  title: Type.String({ minLength: 1 }),
  /** Due time of the current version. */
  dueAt: Instant,
  /** The current version's notice is not acknowledged yet; the work opens it first. */
  noticeFirst: Type.Boolean(),
  workType: Type.Optional(WorkType),
  /** The caller's mentor for this assignment, or null when the work has none. */
  mentor: Type.Optional(Type.Union([closed(Person), Type.Null()])),
  /** A later due time granted to the caller alone, or null; never earlier than dueAt. */
  extendedDueAt: Type.Optional(Type.Union([Instant, Type.Null()])),
  /** The kind of document the assignment asks for (SRV-V13-UGOVOR-VRSTA); absent means text. */
  documentKind: Type.Optional(DocumentKind),
  workKind: Type.Optional(WorkKind),
  /** A practice assignment (F4-STU-R02): the work counts for nothing; absent means not one. */
  isPractice: Type.Optional(Type.Boolean()),
});

const MyCourse = closed({
  id: Uuid,
  name: Type.String({ minLength: 1 }),
  /** The academic year, as `2026/2027`. */
  academicYear: Type.Optional(Type.String({ pattern: "^\\d{4}/\\d{4}$" })),
  /** The caller's open seminar groups of the course, by name; possibly none. */
  groups: Type.Optional(Type.Array(MyGroup)),
  /** The course's teachers: the holder first, then collaborators by family and given name (hr collation), then id. */
  teachers: Type.Optional(Type.Array(CourseTeacher)),
  assignments: Type.Array(MyAssignment),
});

export const studentAssignmentsGet = defineRoute({
  id: "student.assignments.get",
  method: "GET",
  path: "/api/v1/student/assignments",
  inventory: "app/api/student/assignments/route.ts",
  access: "signed_in",
  summary:
    "The courses of the caller's open student memberships and the current version of every assignment in each. Courses by name (hr collation), then id; assignments by due time, then id. The identity comes from the session only.",
  request: {},
  responses: [
    {
      status: 200,
      description: "ready (an empty list when the student has no course)",
      body: closed({ courses: Type.Array(MyCourse) }),
    },
  ],
  errors: [error(401, "unauthorized"), error(503, "unavailable")],
});

// DAN-904: Ductus 4eaa776 src/server/privacy/my-access-log-pages.ts
// (readMyAccessLogPage), which Ductus reads in a page, not a route; the rows
// as the port server/database/my-access-log.ts (DAN-859) reads them.
// A day of the proleptic Gregorian calendar, years 0001 to 9999 (PostgreSQL
// has no year zero): the days of each month and 29 February only in a leap
// year (QA #256 c.6948938937).
const YEAR = "(?!0000)\\d{4}";
const LEAP_YEAR =
  "(?!0000)(?:\\d\\d(?:0[48]|[2468][048]|[13579][26])|(?:[02468][048]|[13579][26])00)";
const MONTH_DAY = [
  "(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])",
  "(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)",
  "02-(?:0[1-9]|1\\d|2[0-8])",
].join("|");
const DAY = `(?:${YEAR}-(?:${MONTH_DAY})|${LEAP_YEAR}-02-29)`;
/** The start of a five-minute window as Date.toISOString gives it. */
const Window = Type.String({
  pattern: `^${DAY}T(?:[01]\\d|2[0-3]):[0-5][05]:00\\.000Z${END}`,
});
const RowId = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
const oneOf = (values: readonly string[]) => Type.Union(values.map((v) => Type.Literal(v)));

export const studentAccessLogGet = defineRoute({
  id: "student.access-log.get",
  method: "GET",
  path: "/api/v1/student/works/{documentId}/access-log",
  inventory: "app/api/student/works/[documentId]/access-log/route.ts",
  access: "student_owner",
  summary:
    "Who opened the caller's own work and when (PRODUCT §5 rule 17): one entry per stored opening of five minutes, newest first; the client groups them into Europe/Zagreb days. No total of visits and no duration (D-274 MQ10). The query names the oldest entry shown, beforeAt and beforeId from next; a page from it holds only windows strictly older. Only both together, on the five-minute grid, a lowercase UUID, not in the future and not before year one are a cursor; anything else, and any other parameter, reads the first page with continued false, never an error, so every opening stays reachable. Another's work, an unknown and a malformed id read the same 404 (C-23). A row the read cannot vouch for makes the whole answer 503.",
  request: {
    params: closed({ documentId: Type.String({ minLength: 1 }) }),
    query: Type.Object({
      beforeAt: Type.Optional(Type.String()),
      beforeId: Type.Optional(Type.String()),
    }),
  },
  responses: [
    {
      status: 200,
      description: "a page of openings, possibly none",
      body: closed({
        entries: Type.Array(
          closed({
            id: RowId,
            at: Window,
            role: oneOf(["teacher", "mentor", "seminar_teacher", "unknown"]),
            surface: oneOf([
              ...["live_view", "process_summary", "fast_path", "replay", "submitted_text"],
              "unknown",
            ]),
            /** Null when the reader has no name pair; never a stand-in. */
            reader: Type.Union([closed({ givenName: Name, familyName: Name }), Type.Null()]),
          }),
        ),
        next: Type.Union([closed({ beforeAt: Window, beforeId: RowId }), Type.Null()]),
        /** Read from a checked cursor. */
        continued: Type.Boolean(),
      }),
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

// DAN-989-1 (Ductus#1836 UGOVOR w989a): the state of the caller's own work
// per assignment, a route of its own because a new member of
// student.assignments.get is a major release of @ductura/contracts
// (scripts/release/README.md, QA #92). The words are those of
// teacher.mentorships.get. The client joins it to student.assignments.get
// by assignments[].id = assignmentId, both lowercase (PostgreSQL's uuid text).
const LowerUuid = Type.String({
  pattern: `^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}${END}`,
});

export const studentAssignmentWorkGet = defineRoute({
  id: "student.assignment-work.get",
  method: "GET",
  path: "/api/v1/student/assignment-work",
  inventory: "app/api/student/assignment-work/route.ts",
  access: "signed_in",
  summary:
    "The state of the caller's own work for every assignment student.assignments.get would list at the same instant: one row per assignment, by assignmentId (lowercase). submitted: the caller has a recorded submission for the assignment, of any of its versions; in_progress: the caller has a work for it (one per student and assignment) and no recorded submission; not_started: no work. The two reads are separate, so a client joins them by lowercase id and shows no state for an assignment without a row on both sides. The identity comes from the session only. A row the read cannot vouch for makes the whole answer 503, never a partial list.",
  request: {},
  responses: [
    {
      status: 200,
      description:
        "ready (an empty list when the student has no course and no open mentorship with an assignment); the rows also cover every assignment student.mentored-assignments.get would list",
      body: closed({
        assignments: Type.Array(
          closed({
            assignmentId: LowerUuid,
            workState: oneOf(["not_started", "in_progress", "submitted"]),
            // SRV-NF4-IZNIMKA-PREDAJA (NF-4, NZ-5 B). Optional only because a new
            // required field breaks clients (server/contracts/breaking.ts), and the
            // summary stays as it was for the same reason.
            lateException: Type.Optional(
              Type.Object(
                { untilAt: Instant },
                {
                  additionalProperties: false,
                  description:
                    "The caller's own latest late-submission exception on the assignment: the teacher's record that this student may still submit until untilAt although the deadline has passed, even when late submission is not allowed (a submission then is still after the deadline). Absent when the caller has none; sent also after untilAt, so a client compares untilAt with the time. Another student's exception is never in the answer.",
                },
              ),
            ),
          }),
        ),
      }),
    },
  ],
  errors: [error(401, "unauthorized"), error(503, "unavailable")],
});

export const studentMyAssignmentsGet = defineRoute({
  id: "student.my-assignments.get",
  method: "GET",
  path: "/api/v1/student/my-assignments",
  inventory: "app/api/student/my-assignments/route.ts",
  access: "signed_in",
  summary:
    "The assignments of the caller's active student course memberships, ordered by course name (hr collation), course id, effective due time and assignment id. The dates come from the current version and the due time includes the caller's extension. A recorded live submission is submitted; otherwise a teacher return of the latest recorded attempt without withdrawal is returned. A request alone does not change the state. With no live submission or return, work is in_progress if it exists and not_started otherwise. The session alone sets the caller and institution.",
  request: {},
  responses: [
    {
      status: 200,
      description: "the caller's assignments, possibly empty",
      headers: ["cache-control"],
      body: closed({
        assignments: Type.Array(
          closed({
            assignmentId: LowerUuid,
            title: Type.String({ minLength: 1 }),
            courseId: LowerUuid,
            courseName: Type.String({ minLength: 1 }),
            opensAt: Instant,
            dueAt: Instant,
            workState: oneOf(["not_started", "in_progress", "submitted", "returned"]),
          }),
        ),
      }),
    },
  ],
  errors: [error(401, "unauthorized"), error(403, "forbidden"), error(503, "unavailable")],
});

// SRV-MOJI-ZADACI-NAPREDAK (Ductus#2063 c.7411124023; owner through Design
// Studio, 4 Dec 2026): how far the caller's own work on each assignment is,
// for the card "Moji zadaci". A route of its own beside student.assignments.get
// and student.my-assignments.get (same rows, joined by assignmentId), so the
// lists keep their shape and the word count, which reads the work's
// checkpoint, is paid only by the client that asks for it. No text of the
// work, no comment and no other person is in the answer.
export const studentAssignmentProgressGet = defineRoute({
  id: "student.assignment-progress.get",
  method: "GET",
  path: "/api/v1/student/assignment-progress",
  inventory: "app/api/student/assignment-progress/route.ts",
  access: "signed_in",
  summary:
    "For every assignment of the caller's open student course memberships (the rows of student.assignments.get), the progress of the caller's own work: its word count, when it was last changed and whether a teacher's feedback on it exists and is unread by the caller. Ordered by assignment id. Only the caller's own work is read; the session alone sets the caller and institution. A row the read cannot vouch for makes the whole answer 503, never a partial list.",
  request: {},
  responses: [
    {
      status: 200,
      description: "the caller's assignments, possibly empty",
      headers: ["cache-control"],
      body: closed({
        assignments: Type.Array(
          closed({
            assignmentId: LowerUuid,
            wordCount: Type.Union([Type.Integer({ minimum: 0 }), Type.Null()], {
              description:
                "Words of the latest saved version of the caller's own text work, counted on the server as the editor counts them (a reading aid, never evidence). Null when there is no work yet, the assignment is not a text (slides, spreadsheet), or the saved version cannot be read (for example after a submission).",
            }),
            lastEditedAt: Type.Union([Instant, Type.Null()], {
              description:
                "When the latest saved revision of the caller's own work was written (the work's opening for a work with no edit yet); null when there is no work.",
            }),
            hasFeedback: Type.Boolean({
              description:
                "A teacher's feedback on the caller's own work exists: a published comment of a teacher, a revision request that is not withdrawn, or a milestone revision request. False when there is no work.",
            }),
            feedbackUnread: Type.Boolean({
              description:
                "At least one of those items has not been opened by the caller (collaboration seen marks). Never true when hasFeedback is false.",
            }),
          }),
        ),
      }),
    },
  ],
  errors: [error(401, "unauthorized"), error(403, "forbidden"), error(503, "unavailable")],
});

// INT-31 (Ductus#2055): the assignments of the caller's open mentorships (a
// thesis has no course, so student.assignments.get never lists it). A route of
// its own, because a new member of student.assignments.get is a major release
// of @ductura/contracts (scripts/release/README.md). The members are those of
// MyAssignment; mentorshipId joins it to student.mentorships.get.
const MentoredAssignment = closed({
  id: Uuid,
  mentorshipId: Uuid,
  title: Type.String({ minLength: 1 }),
  /** Due time of the current version. */
  dueAt: Instant,
  /** The current version's notice is not acknowledged yet; the work opens it first. */
  noticeFirst: Type.Boolean(),
  workType: WorkType,
  /** The mentor, or null when the mentor's name is not recorded. */
  mentor: Type.Union([closed(Person), Type.Null()]),
  /** A later due time granted to the caller alone, or null; never earlier than dueAt. */
  extendedDueAt: Type.Union([Instant, Type.Null()]),
});

export const studentMentoredAssignmentsGet = defineRoute({
  id: "student.mentored-assignments.get",
  method: "GET",
  path: "/api/v1/student/mentored-assignments",
  inventory: "app/api/student/mentored-assignments/route.ts",
  access: "signed_in",
  summary:
    "The current version of every assignment of the caller's open mentorships whose mentor holds a confirmed teacher role: the works the caller may open by the mentorship relation, not by a course. By due time, then id. The identity comes from the session only. A row the read cannot vouch for makes the whole answer 503, never a partial list.",
  request: {},
  responses: [
    {
      status: 200,
      description:
        "ready (an empty list when the student has no open mentorship with an assignment)",
      body: closed({ assignments: Type.Array(MentoredAssignment) }),
    },
  ],
  errors: [error(401, "unauthorized"), error(503, "unavailable")],
});

// SRV-02 (Ductus#2028 c.7008147932, PO-7): the student has opened the notice
// of an assignment version, before acknowledging it. A record of reading only:
// it opens no work and replaces no acknowledgment (institution.acknowledgment.post).
export const studentNoticeReadPost = defineRoute({
  id: "student.notice-read.post",
  method: "POST",
  path: "/api/v1/student/assignments/{assignmentId}/notice-read",
  inventory: "app/api/student/assignments/[assignmentId]/notice-read/route.ts",
  access: "student_enrolled",
  summary:
    "Records that the caller read the notice of the given version of an assignment of their open student membership (PO-7). The body is exactly {versionNo}, at most 128 bytes, sent as application/json (charset utf-8 only). Idempotent: a repeated call answers the first readAt. A malformed assignment id is 400 invalid_assignment_id, judged before the session; another's assignment and an unknown one are the same 404 (C-23); a version that is no longer current is 409 conflict and nothing is recorded.",
  request: {
    params: closed({ assignmentId: Type.String({ minLength: 1 }) }),
    contentType: "application/json",
    maxBodyBytes: 128,
    body: closed({ versionNo: Type.Integer({ minimum: 1, maximum: 2_147_483_647 }) }),
  },
  responses: [
    {
      status: 200,
      description: "read (now or before)",
      body: closed({ readAt: Instant }),
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(400, "invalid_assignment_id"),
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(404, "not_found"),
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

// UGOVORI-API (Ductus#2028 c.7019543739, approved as SRV-NG in c.7019668458):
// the notice of the current version of an assignment, as E-6 shows it before
// the work opens. Every member of the notice fingerprint (DAN-306,
// server/domain/notice/fingerprint.ts NOTICE_FINGERPRINT_FIELDS) is here, so
// the browser computes the fingerprint it acknowledges from exactly what it
// showed; the fingerprint itself is never sent. No handler yet (CONTRACT_ONLY).
const AiPurpose = oneOf([
  ...["formatting", "proofreading", "literature_search", "transcription", "translation"],
]);
const WordCount = Type.Integer({ minimum: 1, maximum: 1_000_000 });
const WordBound = Type.Union([WordCount, Type.Null()]);
/**
 * ED-D-SVRHE-SRV: the teacher's reason for each purpose the version does not
 * allow, as institution.assignment-versions.post took it; absent when there is
 * none. When present, a member of the notice fingerprint: the canonical key
 * order is aiPolicy, aiPurposeReasons, aiPurposes, dueAt, evidenceProfile,
 * instructions, opensAt, templateVersion, title, wordMax, wordMin, workType,
 * and the keys of aiPurposeReasons are in UTF-16 code-unit order.
 */
const AiPurposeReasons = Type.Object(
  {
    formatting: Type.Optional(Type.String({ minLength: 1 })),
    proofreading: Type.Optional(Type.String({ minLength: 1 })),
    literature_search: Type.Optional(Type.String({ minLength: 1 })),
    transcription: Type.Optional(Type.String({ minLength: 1 })),
    translation: Type.Optional(Type.String({ minLength: 1 })),
  },
  {
    additionalProperties: false,
    description:
      "ED-D-SVRHE-SRV: the reason for each AI purpose the version does not allow; absent when none. When present, a member of the notice fingerprint, between aiPolicy and aiPurposes, its keys in UTF-16 code-unit order.",
  },
);

export const studentNoticeGet = defineRoute({
  id: "student.notice.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/notice",
  inventory: "app/api/student/assignments/[assignmentId]/notice/route.ts",
  access: "student_enrolled",
  summary:
    "The notice of the current version of an assignment of the caller's open student membership (E-6): the content of that version as the notice shows it, the notice template version, and when the caller first read it (PO-7, student.notice-read.post) and acknowledged it (institution.acknowledgment.post), each null until then. The fields are exactly those of the notice fingerprint (DAN-306), instants as Date.toISOString writes them; the browser computes the fingerprint from them and sends it with versionNo to institution.acknowledgment.post. aiPurposes is empty when aiPolicy is prohibited. The identity comes from the session only. Sec-Fetch-Site, when sent, other than same-origin is 403. Another's assignment, an unknown one and a malformed id are the same 404 (C-23). A row the read cannot vouch for makes the whole answer 503.",
  request: { params: closed({ assignmentId: Type.String({ minLength: 1 }) }) },
  responses: [
    {
      status: 200,
      description: "the notice",
      body: closed({
        assignmentId: LowerUuid,
        versionNo: Type.Integer({ minimum: 1, maximum: 2_147_483_647 }),
        /** NOTICE_TEMPLATE_VERSION of the static text the notice shows around these fields. */
        templateVersion: Type.Integer({ minimum: 1, maximum: 2_147_483_647 }),
        title: Type.String({ minLength: 1 }),
        instructions: Type.String(),
        workType: WorkType,
        opensAt: Instant,
        dueAt: Instant,
        aiPolicy: oneOf(["prohibited", "partially_allowed", "encouraged"]),
        aiPurposes: Type.Array(AiPurpose, { maxItems: 5 }),
        evidenceProfile: oneOf(["basic", "extended"]),
        wordMin: WordBound,
        wordMax: WordBound,
        aiPurposeReasons: Type.Optional(AiPurposeReasons),
        readAt: Type.Union([Instant, Type.Null()]),
        acknowledgedAt: Type.Union([Instant, Type.Null()]),
        /**
         * SRV-ASIST-CITANJE (Ductus#2055): the purpose catalog of this version,
         * whose keys aiPurposes names; the assistant request sends it back as
         * purposeCatalogVersion. Not a member of the notice fingerprint.
         */
        purposeCatalogVersion: Type.Optional(Type.Integer({ minimum: 1, maximum: 2_147_483_647 })),
        /**
         * SRV-EDI-R08: the assistant of this assignment only summarises
         * (aiSummaryOnly of institution.assignment-versions.post). Not a member
         * of the notice fingerprint; the server always sends it.
         */
        aiSummaryOnly: Type.Optional(Type.Boolean()),
        /**
         * F4-STU-R11-SRV (P-16): the fingerprint content of the version before
         * this one, for "what changed (v1 → v2)"; null when this version is the
         * first. Not a member of the notice fingerprint; the server always sends it.
         */
        previousVersion: Type.Optional(
          Type.Union([
            closed({
              versionNo: Type.Integer({ minimum: 1, maximum: 2_147_483_647 }),
              title: Type.String({ minLength: 1 }),
              instructions: Type.String(),
              workType: WorkType,
              opensAt: Instant,
              dueAt: Instant,
              aiPolicy: oneOf(["prohibited", "partially_allowed", "encouraged"]),
              aiPurposes: Type.Array(AiPurpose, { maxItems: 5 }),
              evidenceProfile: oneOf(["basic", "extended"]),
              wordMin: WordBound,
              wordMax: WordBound,
              aiPurposeReasons: Type.Optional(AiPurposeReasons),
            }),
            Type.Null(),
          ]),
        ),
        /**
         * F4-STU-R08-SRV: the name of the assignment's course; null for a
         * mentored work, which has no course. Not a member of the notice
         * fingerprint; the server always sends it.
         */
        courseName: Type.Optional(Type.Union([Type.String({ minLength: 1 }), Type.Null()])),
        /**
         * F4-STU-R08-SRV: "given family" of the mentor: of the open mentorship
         * for a mentored work, else of the teachers of the caller's own seminar
         * groups in the course, in name order joined by ", ". Null when there is
         * none or no name is recorded. Not a member of the notice fingerprint;
         * the server always sends it.
         */
        mentorName: Type.Optional(
          Type.Union([Type.String({ minLength: 1 }), Type.Null()], {
            description:
              'A display string only: one mentor, or several teachers joined by ", ". Clients show it as is and never split or parse it.',
          }),
        ),
        /**
         * F4-STU-R08-SRV (P-B4): whether aiPolicy, aiPurposes (as a set),
         * evidenceProfile or import of this version differ from the faculty
         * rule version the assignment is bound to (M2.12-P01b). Not a member
         * of the notice fingerprint.
         */
        differsFromFacultyRules: Type.Optional(
          Type.Boolean({
            description:
              "true when the settings of this version that the faculty rule prescribes (AI policy, purposes, evidence profile, import) differ from the faculty rule version the assignment is bound to, false when they are the same. Absent when there is nothing to compare: the version is bound to no faculty rule version, or its evidence profile is basic (no comparison for basic, decision of 27 Nov 2026). A later faculty rule version does not change it.",
          }),
        ),
      }),
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

// SRV-19 adds routes because a new member of an existing closed body would
// require a major release of @ductura/contracts.
const assignmentParams = closed({ assignmentId: Type.String({ minLength: 1 }) });
const assignmentReadErrors = [
  error(401, "unauthorized"),
  error(404, "not_found"),
  error(503, "unavailable"),
] as const;

export const studentSubmissionGet = defineRoute({
  id: "student.submission.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/submission",
  inventory: "app/api/student/assignments/[assignmentId]/submission/route.ts",
  access: "student_enrolled",
  summary:
    "The caller's submission for this assignment. An accessible assignment with no submission returns none. ceka means the submission was recorded but no signed receipt is attached yet. potvrdeno carries the same signed receipt as submission.submit.post. An inaccessible, unknown or malformed assignment id returns 404.",
  request: { params: assignmentParams },
  responses: [{ status: 200, description: "submission state", body: StudentSubmissionState }],
  errors: assignmentReadErrors,
});

// SRV-KOD-POTVRDE (Ductus#2059, S-08): the "Kod potvrde" the server issued when the
// receipt of the own submission was bound. A route of its own: a new member of the closed
// body of student.submission.get would be a major release of @ductura/contracts.
export const studentSubmissionConfirmationCodeGet = defineRoute({
  id: "student.submission-confirmation-code.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/submission/confirmation-code",
  inventory: "app/api/student/assignments/[assignmentId]/submission/confirmation-code/route.ts",
  access: "student_enrolled",
  summary:
    "The confirmation code of the caller's own submission: 16 characters in 4 groups of 4 from the alphabet without I, L, O and U (for example DK7M-4Q9P-X2HT-R8VN), issued and stored by the server when the signed receipt is bound. code is null when there is no submission, it was withdrawn or it still waits for its receipt (ceka). An inaccessible, unknown or malformed assignment id returns 404.",
  request: { params: assignmentParams },
  responses: [
    {
      status: 200,
      description: "the code, or null before the receipt is bound",
      body: closed({
        code: Type.Union([ConfirmationCode, Type.Null()]),
      }),
    },
  ],
  errors: assignmentReadErrors,
});

// R-203: a route of its own. A new kind of receipt in the closed state of
// student.submission.get would be an answer that its clients refuse.
export const studentSubmissionUnconfirmedReceiptGet = defineRoute({
  id: "student.submission-unconfirmed-receipt.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/submission/unconfirmed-receipt",
  inventory: "app/api/student/assignments/[assignmentId]/submission/unconfirmed-receipt/route.ts",
  access: "student_enrolled",
  summary:
    "The signed receipt (v4) of the caller's own submission whose record of origin was checked and could not be confirmed as unbroken. It confirms the submitted text, its time and its deadline; about the record it says only that its continuity is not confirmed. receipt is null when there is no submission, it was withdrawn, the check or the signature is still pending, or the submission has the receipt of student.submission.get. An inaccessible, unknown or malformed assignment id returns 404.",
  request: { params: assignmentParams },
  responses: [
    {
      status: 200,
      description: "the receipt, or null when there is none of this kind",
      body: closed({ receipt: Type.Union([SignedSubmissionReceiptV4, Type.Null()]) }),
    },
  ],
  errors: assignmentReadErrors,
});

const WordRange = Type.Union([
  closed({ min: WordCount, max: WordBound }),
  closed({ min: Type.Null(), max: WordCount }),
  Type.Null(),
]);

export const studentAssignmentRequirementsGet = defineRoute({
  id: "student.assignment-requirements.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/requirements",
  inventory: "app/api/student/assignments/[assignmentId]/requirements/route.ts",
  access: "student_enrolled",
  summary:
    "The word range of the current assignment version. A null bound leaves that end open; when both bounds are present min is at most max. A null range means neither bound is set. An inaccessible, unknown or malformed assignment id returns 404.",
  request: { params: assignmentParams },
  responses: [{ status: 200, description: "word range", body: closed({ wordRange: WordRange }) }],
  errors: assignmentReadErrors,
});

// SRV-ED-PROFIL-ALATI (ED-CIJELI B64, Ductus#2063; docs/contracts/profile-tools-v1.md): the extra
// editor tools of the assignment's profile, for its student. A route of its own, not a member of
// student.assignment-requirements.get (a new member of an existing route is a major release). The
// teacher of the assignment sets them (teacher.assignment-profile-tools.put); who set them and when is
// not here.
export const studentAssignmentProfileToolsGet = defineRoute({
  id: "student.assignment-profile-tools.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/profile-tools",
  inventory: "app/api/student/assignments/[assignmentId]/profile-tools/route.ts",
  access: "student_enrolled",
  summary:
    "The extra editor tools of the assignment's profile (formula, code, chem), each at most once and in that order; [] is none, the default. Only a student of the assignment reads them; a teacher, another student, an unknown or a malformed assignment returns 404.",
  request: { params: assignmentParams },
  responses: [
    {
      status: 200,
      description: "the tools",
      body: closed({ tools: ProfileTools }),
      headers: ["cache-control"],
    },
  ],
  errors: assignmentReadErrors,
});

// SRV-NF1-PREDANO (Ductus#2055, NF-1 P-6): when each own submission was confirmed, for the
// whole list at once. A route of its own, not two fields of student.assignment-work.get: a
// new member of an existing route is a major release of @ductura/contracts
// (scripts/release/README.md, QA #92). The values are those of the signed receipt
// (receipt.payload.requestedAt and .afterDeadline), so the list never says more than
// student.submission.get would for the same assignment.
/** isSubmissionInstant: the database clock with exactly six fraction digits, in UTC. */
const Microsecond = Type.String({
  pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{6}Z$",
});

export const studentAssignmentSubmissionsGet = defineRoute({
  id: "student.assignment-submissions.get",
  method: "GET",
  path: "/api/v1/student/assignment-submissions",
  inventory: "app/api/student/assignment-submissions/route.ts",
  access: "signed_in",
  summary:
    "When the caller's own submission was confirmed, for every assignment student.assignment-work.get would list at the same instant: one row per assignment, by assignmentId (lowercase). With a signed receipt, submittedAt and afterDeadline are receipt.payload.requestedAt and receipt.payload.afterDeadline of the receipt student.submission.get returns. With no submission, a withdrawn one or one still waiting for its receipt (ceka), both are null. The identity comes from the session only, so the list holds only the caller's own assignments. A row or a receipt the read cannot vouch for makes the whole answer 503, never a partial list.",
  request: {},
  responses: [
    {
      status: 200,
      description: "ready (an empty list when the student has no course)",
      body: closed({
        assignments: Type.Array(
          Type.Union([
            closed({
              assignmentId: LowerUuid,
              submittedAt: Microsecond,
              afterDeadline: Type.Boolean(),
            }),
            closed({
              assignmentId: LowerUuid,
              submittedAt: Type.Null(),
              afterDeadline: Type.Null(),
            }),
          ]),
        ),
      }),
    },
  ],
  errors: [error(401, "unauthorized"), error(503, "unavailable")],
});

const NoteText = Type.String({
  pattern: `^(?=[\\s\\S]*\\S)(?:${CODE_POINT}|[^\\u0000\\uD800-\\uDFFF]){1,600}${END}`,
});
const noteFields = { id: LowerUuid, text: NoteText, createdAt: Instant };
// R-146: what marks a note as a self-report of an omitted source: the submitted revision it is about.
const SelfReport = closed({ revision: Type.Integer({ minimum: 1 }) });
// selfReport is present only on a note added with student.source-self-reports.post.
const SubmissionNote = closed({ ...noteFields, selfReport: Type.Optional(SelfReport) });

export const studentSubmissionNotesGet = defineRoute({
  id: "student.submission-notes.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/submission-notes",
  inventory: "app/api/student/assignments/[assignmentId]/submission-notes/route.ts",
  access: "student_enrolled",
  summary: "The caller's notes for an accessible assignment, oldest first, then by id.",
  request: { params: assignmentParams },
  responses: [
    {
      status: 200,
      description: "notes, possibly empty",
      body: closed({ notes: Type.Array(SubmissionNote) }),
    },
  ],
  errors: assignmentReadErrors,
});

export const studentSubmissionNotesPost = defineRoute({
  id: "student.submission-notes.post",
  method: "POST",
  path: "/api/v1/student/submission-notes",
  inventory: "app/api/student/submission-notes/route.ts",
  access: "student_enrolled",
  summary:
    "Adds a note for the caller's assignment. The text has 1 to 600 Unicode code points and contains a non-whitespace character. Notes are append-only and stay separate from the submission and signed receipt.",
  request: {
    contentType: "application/json",
    // Fits 600 supplementary characters even when sent as escaped surrogate pairs.
    maxBodyBytes: 8192,
    body: closed({
      assignmentId: LowerUuid,
      text: NoteText,
      requestKey: RequestKeyWithoutConflict,
    }),
  },
  responses: [{ status: 201, description: "added note", body: closed(noteFields) }],
  errors: [
    ...MUTATION_GUARD,
    ...assignmentReadErrors,
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
  ],
});

export const studentSourceSelfReportsPost = defineRoute({
  id: "student.source-self-reports.post",
  method: "POST",
  path: "/api/v1/student/source-self-reports",
  inventory: "app/api/student/source-self-reports/route.ts",
  access: "student_enrolled",
  summary:
    "Records, with the time, that the caller left a source out of the work they submitted. It is a note of student.submission-notes.get and teacher.submission-notes.get with selfReport, the submitted revision it is about; the submission, its receipt, the declaration and the sources stay as submitted. The text follows the rules of student.submission-notes.post. Only after a submission: before it, or after the submission was withdrawn or returned, the answer is 409 work_not_submitted and nothing is recorded, as sources and the declaration are corrected in the draft itself. Self-reports are append-only.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 8192,
    body: closed({
      assignmentId: LowerUuid,
      text: NoteText,
      requestKey: RequestKeyWithConflict,
    }),
  },
  responses: [
    {
      status: 201,
      description: "recorded self-report",
      body: closed({ ...noteFields, selfReport: SelfReport }),
    },
  ],
  errors: [
    ...studentSubmissionNotesPost.errors,
    error(409, "work_not_submitted"),
    error(409, "conflict"),
  ],
});

// The note shape, shared with the teacher's read (SRV-F4-NAS-R11).
export { SubmissionNote };

// NF-S-ARHIVA-SRV (Ductus#2071, NALOG c.7641822794): "Moja arhiva". The
// existing reads (student-work.works.get, student.my-assignments.get,
// student.assignment-work.get) keep reading the open memberships only, so a
// student who leaves a course keeps the list of works here, a route of its
// own. Only the caller's own works: another student's work is never in the
// answer, and the per-work routes keep answering 404 for it. Nothing of a
// teacher (grade, note, criteria) and no text of a work.
const ArchiveSubmission = closed({
  /** When the submission was asked for. */
  submittedAt: Instant,
  /** It was asked for after the caller's due time of that moment. */
  afterDeadline: Type.Boolean(),
  /** The caller withdrew it later; it stays in the list, marked. */
  withdrawn: Type.Boolean(),
});

export const studentArchiveGet = defineRoute({
  id: "student.archive.get",
  method: "GET",
  path: "/api/v1/student/archive",
  inventory: "app/api/student/archive/route.ts",
  access: "signed_in",
  summary:
    "The caller's own works with their submissions, also of a course whose student membership is closed, for as long as the work is kept: a work deleted by the retention period is no longer listed. Ordered by academic year (newest first), course name, assignment title and work id. Per work: course, academic year, assignment, every submission oldest first (when it was asked for, after the deadline or not, withdrawn or not) and the day the retention period deletes it. Nothing of a teacher and no other person; the session alone sets the caller and institution. A row the read cannot vouch for makes the whole answer 503, never a partial list.",
  request: {},
  responses: [
    {
      status: 200,
      description: "the caller's own works, possibly none",
      headers: ["cache-control"],
      body: closed({
        works: Type.Array(
          closed({
            workId: Type.String({ minLength: 1, maxLength: 256 }),
            workKind: WorkKind,
            assignmentId: LowerUuid,
            assignmentTitle: Type.String({ minLength: 1 }),
            courseId: LowerUuid,
            courseName: Type.String({ minLength: 1 }),
            /** The academic year, as `2026/2027`. */
            academicYear: Type.String({ pattern: `^\\d{4}/\\d{4}${END}` }),
            submissions: Type.Array(ArchiveSubmission),
            deletesOn: Type.Union(
              [Type.String({ pattern: `^\\d{4}-\\d{2}-\\d{2}${END}` }), Type.Null()],
              {
                description:
                  "The day (YYYY-MM-DD, UTC) the retention period deletes the work. Null while the period of the work's versions is not decided (D-30); then the work is not deleted by retention.",
              },
            ),
          }),
        ),
      }),
    },
  ],
  errors: [error(401, "unauthorized"), error(403, "forbidden"), error(503, "unavailable")],
});

export const studentRoutes = [
  studentAssignmentsGet,
  studentAccessLogGet,
  studentAssignmentWorkGet,
  studentMyAssignmentsGet,
  studentAssignmentProgressGet,
  studentMentoredAssignmentsGet,
  studentNoticeReadPost,
  studentNoticeGet,
  studentSubmissionGet,
  studentAssignmentRequirementsGet,
  studentAssignmentProfileToolsGet,
  studentAssignmentSubmissionsGet,
  studentSubmissionConfirmationCodeGet,
  studentSubmissionUnconfirmedReceiptGet,
  studentSubmissionNotesGet,
  studentSubmissionNotesPost,
  studentSourceSelfReportsPost,
  studentArchiveGet,
] as const;
