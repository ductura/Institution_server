import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { AiLevelKey, DocumentKind, WorkKind, MUTATION_GUARD } from "./shared.ts";
import { assignmentGradeGet } from "./assignments.ts";
import { MentorshipTransferPreview } from "./mentorship.ts";
import { Name } from "./teacher.ts";
import { ROSTER_IMPORT_MAX_CSV_LENGTH, ROSTER_IMPORT_MAX_ROWS } from "./roster-import.ts";

// Literal port of Ductus 078c780: src/server/institution/create-course.ts,
// assignment-version-route.ts with create-assignment.ts (the content of a
// version), enrollment-code-route.ts, enrollment-code-revocation-route.ts,
// student-removal-route.ts, student-return-route.ts and the two teacher role
// routes, all in front of mutation-route.ts. Who may do what is the decision
// of the SECURITY DEFINER RPC behind each; the caller comes only from the
// session. The handlers are server/http/institution-courses.ts; the two
// teacher role routes are server/http/teacher-roles (SRV-ULOGA-POTVRDA-OPOZIV).

/** A UUID in any case (mutation-route.ts UUID /i). */
const Uuid = Type.String({
  pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
});
const END = "(?![\\s\\S])";
const MAX_VERSION = 2_147_483_647;
/**
 * One code point as Array.from counts it: a surrogate pair, a lone surrogate
 * or any other unit. The three are disjoint, so a long string never
 * backtracks between them.
 */
const codePoint = (excluded: string) =>
  `(?:[\\uD800-\\uDBFF][\\uDC00-\\uDFFF]|[\\uD800-\\uDBFF](?![\\uDC00-\\uDFFF])|[^\\uD800-\\uDBFF${excluded}])`;
const AiPolicy = Type.Union([
  Type.Literal("prohibited"),
  Type.Literal("partially_allowed"),
  Type.Literal("encouraged"),
]);

/**
 * The refusals of every route in front of readJsonMutation: the guard, the
 * session's shape, a malformed path id or body (422), the content type, the
 * body frame, JSON, and rpcErrorResponse (401, 403, else 503).
 */
const MUTATION_ERRORS = [
  ...MUTATION_GUARD,
  error(401, "unauthorized"),
  error(422, "invalid_input"),
  error(415, "unsupported_media_type"),
  error(400, "invalid_json"),
  error(403, "forbidden"),
  error(503, "unavailable"),
] as const;

/**
 * Exactly {} (readEmptyMutation). maxProperties says it: closed({}) compiles to
 * [].includes(key), which TypeScript types as never.
 */
const EMPTY_BODY = {
  contentType: "application/json",
  maxBodyBytes: 64,
  body: Type.Object({}, { maxProperties: 0 }),
} as const;

export const coursesPost = defineRoute({
  id: "institution.courses.post",
  method: "POST",
  path: "/api/v1/institution/courses",
  inventory: "app/api/institution/courses/route.ts",
  access: "teacher",
  summary:
    "A teacher creates a course in their institution: exactly {name, academicYear, aiPolicy}, at most 2 KiB, sent as application/json (only the media type before any parameter is judged). The name is 1 to 160 UTF-16 units with no space at either end; the academic year is two consecutive years such as 2026/2027. The same course sent again answers its id, never a second course.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 2048,
    body: closed({
      name: Type.String({
        minLength: 1,
        maxLength: 160,
        pattern: `^(?!\\s)[\\s\\S]*(?<!\\s)${END}`,
      }),
      academicYear: Type.String({ pattern: `^[0-9]{4}/[0-9]{4}${END}` }),
      aiPolicy: AiPolicy,
      aiLevelKey: Type.Optional(AiLevelKey),
    }),
  },
  responses: [{ status: 200, description: "the course", body: closed({ id: Uuid }) }],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(403, "forbidden"),
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

/** A word bound of institution.is_word_range, or null for none. */
const WordBound = Type.Union([Type.Integer({ minimum: 1, maximum: 1_000_000 }), Type.Null()]);
/** ISO_INSTANT of create-assignment.ts; the calendar and the UTC years 1000 to 9999 are the server's. */
const Instant = Type.String({
  pattern: `^\\d{4}-\\d{2}-\\d{2}T(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d{1,6})?(?:Z|[+-](?:(?:0\\d|1[0-3]):[0-5]\\d|14:00))${END}`,
});

/**
 * One reason (ED-D-SVRHE-SRV): 1 to 300 code points, no control or format
 * character of institution.is_plain_label, no space at either end. NFC is the
 * server's 422.
 */
const PurposeReason = Type.String({
  pattern: `^(?!\\s)(?:${codePoint("\\u0000-\\u001F\\u007F-\\u009F\\u00AD\\u061C\\u180E\\u200B-\\u200F\\u2028-\\u202E\\u2060-\\u206F\\uFEFF\\uFFF9-\\uFFFB")}){1,300}(?<!\\s)${END}`,
});
/** The reasons of the purposes a version does not allow (ED-D-SVRHE-SRV). */
const PurposeReasons = Type.Object(
  {
    formatting: Type.Optional(PurposeReason),
    proofreading: Type.Optional(PurposeReason),
    literature_search: Type.Optional(PurposeReason),
    transcription: Type.Optional(PurposeReason),
    translation: Type.Optional(PurposeReason),
  },
  {
    additionalProperties: false,
    description:
      "ED-D-SVRHE-SRV: the teacher's reason for each AI purpose this version does not allow, keyed by purpose. A purpose in aiPurposes has no reason (422); absent and {} are the same: no reasons. Part of the immutable version. In the notice fingerprint (student.notice.get) only when non-empty: the canonical key order is then aiPolicy, aiPurposeReasons, aiPurposes, dueAt, evidenceProfile, instructions, opensAt, templateVersion, title, wordMax, wordMin, workType, and the keys of aiPurposeReasons are in UTF-16 code-unit order. The reads leave the field out when the version gives no reason.",
  },
);

/** The content of an assignment version (create-assignment.ts parseAssignmentInput). */
const ASSIGNMENT_CONTENT = {
  title: Type.String({ pattern: `^(?:${codePoint("\\u0000")}){1,200}${END}` }),
  instructions: Type.String({ pattern: `^(?:${codePoint("\\u0000")}){0,20000}${END}` }),
  workType: Type.Union(
    [
      "short_paper",
      "essay",
      "seminar_paper",
      "bachelor_thesis",
      "master_thesis",
      "specialist_thesis",
      "doctoral_thesis",
    ].map((type) => Type.Literal(type)),
  ),
  opensAt: Instant,
  dueAt: Instant,
  aiPolicy: AiPolicy,
  aiPurposes: Type.Array(
    Type.Union(
      ["formatting", "proofreading", "literature_search", "transcription", "translation"].map(
        (purpose) => Type.Literal(purpose),
      ),
    ),
    // Repeated purposes are the server's 422: TypeBox checks uniqueItems with a hash the
    // generated validator does not carry.
    { maxItems: 5 },
  ),
  evidenceProfile: Type.Union([Type.Literal("basic"), Type.Literal("extended")]),
  importAllowed: Type.Boolean(),
  wordMin: WordBound,
  wordMax: WordBound,
  aiPurposeReasons: Type.Optional(PurposeReasons),
};

/** What the two writes add to the content (SRV-V13-VRSTA-POST); the reads carry it already. */
const ASSIGNMENT_KIND = {
  /** The kind of document the assignment asks for; absent means text, as in the reads. */
  documentKind: Type.Optional(DocumentKind),
  workKind: Type.Optional(WorkKind),
};

export const assignmentVersionsPost = defineRoute({
  id: "institution.assignment-versions.post",
  method: "POST",
  path: "/api/v1/institution/assignments/{assignmentId}/versions",
  inventory: "app/api/institution/assignments/[assignmentId]/versions/route.ts",
  access: "course_teacher",
  summary:
    "A teacher of the assignment publishes its next version against the version they saw: {expectedVersion} and the whole content, both word bounds named (null drops one), at most 90 000 bytes. A tightening of the rules, an AI purpose under a prohibited policy, wordMin above wordMax or an impossible date is 422; a stale version is 409 version_conflict, and of two requests with the same version one writes.",
  request: {
    params: closed({ assignmentId: Uuid }),
    contentType: "application/json",
    maxBodyBytes: 90_000,
    body: closed({
      expectedVersion: Type.Integer({ minimum: 1, maximum: MAX_VERSION }),
      ...ASSIGNMENT_CONTENT,
      ...ASSIGNMENT_KIND,
    }),
  },
  responses: [
    {
      status: 201,
      description: "published",
      body: closed({
        assignmentId: Type.String({
          pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
        }),
        versionNo: Type.Integer({ minimum: 2, maximum: MAX_VERSION }),
      }),
    },
  ],
  errors: [...MUTATION_ERRORS, error(409, "version_conflict")],
});

export const enrollmentCodePost = defineRoute({
  id: "institution.enrollment-code.post",
  method: "POST",
  path: "/api/v1/institution/courses/{courseId}/enrollment-code",
  inventory: "app/api/institution/courses/[courseId]/enrollment-code/route.ts",
  access: "course_teacher",
  summary:
    "A teacher of the course issues its enrolment code, valid until {validUntil}, replacing any earlier one; at most 1 KiB. The instant keeps its offset and fraction as sent; an impossible date or one the database refuses is 422.",
  request: {
    params: closed({ courseId: Uuid }),
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: closed({
      validUntil: Type.String({
        pattern: `^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{1,6})?(?:Z|[+-]\\d{2}:\\d{2})${END}`,
      }),
    }),
  },
  responses: [
    {
      status: 200,
      description: "the code",
      body: closed({ code: Type.String({ pattern: "^[0-9A-F]{4}(?:-[0-9A-F]{4}){3}$" }) }),
    },
  ],
  errors: [...MUTATION_ERRORS],
});

export const enrollmentCodeRevocationPost = defineRoute({
  id: "institution.enrollment-code-revocation.post",
  method: "POST",
  path: "/api/v1/institution/courses/{courseId}/enrollment-code/revocation",
  inventory: "app/api/institution/courses/[courseId]/enrollment-code/revocation/route.ts",
  access: "course_teacher",
  summary:
    "A teacher of the course revokes its enrolment code. The body is exactly {}; revoked is false when there was no code to revoke.",
  request: { params: closed({ courseId: Uuid }), ...EMPTY_BODY },
  responses: [
    { status: 200, description: "revoked or not", body: closed({ revoked: Type.Boolean() }) },
  ],
  errors: [...MUTATION_ERRORS],
});

export const studentRemovalPost = defineRoute({
  id: "institution.student-removal.post",
  method: "POST",
  path: "/api/v1/institution/courses/{courseId}/students/{studentId}/removal",
  inventory: "app/api/institution/courses/[courseId]/students/[studentId]/removal/route.ts",
  access: "course_teacher",
  summary:
    "A teacher of the course ends one student's membership. The body is exactly {}; removed is false when that user holds no open student membership there.",
  request: { params: closed({ courseId: Uuid, studentId: Uuid }), ...EMPTY_BODY },
  responses: [
    { status: 200, description: "removed or not", body: closed({ removed: Type.Boolean() }) },
  ],
  errors: [...MUTATION_ERRORS],
});

export const studentReturnPost = defineRoute({
  id: "institution.student-return.post",
  method: "POST",
  path: "/api/v1/institution/courses/{courseId}/students/{studentId}/return-permission",
  inventory:
    "app/api/institution/courses/[courseId]/students/[studentId]/return-permission/route.ts",
  access: "course_teacher",
  summary:
    "A teacher of the course lets one removed student enrol again; the student still needs a valid code. The body is exactly {}; allowed is false when nothing was blocking that student there.",
  request: { params: closed({ courseId: Uuid, studentId: Uuid }), ...EMPTY_BODY },
  responses: [
    { status: 200, description: "allowed or not", body: closed({ allowed: Type.Boolean() }) },
  ],
  errors: [...MUTATION_ERRORS],
});

export const roleConfirmationPost = defineRoute({
  id: "institution.role-confirmation.post",
  method: "POST",
  path: "/api/v1/institution/teachers/{teacherId}/role-confirmation",
  inventory: "app/api/institution/teachers/[teacherId]/role-confirmation/route.ts",
  access: "institution_admin",
  summary:
    "An administrator of the institution confirms one candidate as a teacher. The body is exactly {}. A caller who is not an administrator is 403; for an administrator every candidate that cannot be confirmed (themself, another institution's, a missing one, one whose last login gave no right) is the same 404.",
  request: { params: closed({ teacherId: Uuid }), ...EMPTY_BODY },
  responses: [
    { status: 200, description: "confirmed", body: closed({ confirmed: Type.Literal(true) }) },
  ],
  errors: [...MUTATION_ERRORS, error(404, "not_found")],
});

export const roleRevocationPost = defineRoute({
  id: "institution.role-revocation.post",
  method: "POST",
  path: "/api/v1/institution/teachers/{teacherId}/role-revocation",
  inventory: "app/api/institution/teachers/[teacherId]/role-revocation/route.ts",
  access: "institution_admin",
  summary:
    "An administrator of the institution ends one person's confirmed teacher role. The body is exactly {}; revoked is false when that person holds no active confirmed teacher role in the caller's institution, so another institution's person looks the same as a missing one.",
  // NF-A-MENTOR-PRIJENOS-SRV: pendingTransfer (optional, so additive) is what the person still holds
  // that needs a transfer, as mentorship.transfer-preview.get gives it, instead of leaving it
  // silently; absent for a person who is not an account of the caller's institution.
  description:
    "Since 1.311.0 the answer carries pendingTransfer for a person of the caller's institution: the open mentorships, the thesis committee places in force and the courses the person still holds, as mentorship.transfer-preview.get gives them; move them with mentorship.transfer.post and the course handover. It is absent for a person of another institution or a missing one.",
  request: { params: closed({ teacherId: Uuid }), ...EMPTY_BODY },
  responses: [
    {
      status: 200,
      description: "revoked or not",
      body: closed({
        revoked: Type.Boolean(),
        pendingTransfer: Type.Optional(MentorshipTransferPreview),
      }),
    },
  ],
  errors: [...MUTATION_ERRORS],
});

// SRV-03 (Ductus#2028 c.7008147932, wave 4): the administrator creates a
// course with its holder and groups (A-7), the course team keeps its seminar
// groups (C-7), and a teacher of the course creates an assignment (the
// contract of the PENDING course-assignments route). The two course routes
// are new routes, not a change of institution.courses.post: who may call it
// and its body are part of API v1 (server/contracts/breaking.ts). Who may do
// what is the decision of the SECURITY DEFINER RPC behind each; the caller
// comes only from the session. No handler yet (CONTRACT_ONLY).

/** institution.is_plain_label: 1 to 200 UTF-16 units, no space at either end. */
const Label = (maxLength: number) =>
  Type.String({ minLength: 1, maxLength, pattern: `^(?!\\s)[\\s\\S]*(?<!\\s)${END}` });
/** A lowercase UUID, as PostgreSQL writes uuid. */
const LowerUuid = Type.String({
  pattern: `^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}${END}`,
});

export const adminCoursesPost = defineRoute({
  id: "institution.admin-courses.post",
  method: "POST",
  path: "/api/v1/institution/admin/courses",
  inventory: "app/api/institution/admin/courses/route.ts",
  access: "institution_admin",
  summary:
    "An administrator of the institution creates a course: exactly {name, academicYear, aiPolicy, holderId, groups}, at most 8 KiB, sent as application/json (charset utf-8 only). holderId is a confirmed teacher of the same institution, who becomes the course's holder and a teacher of it; groups are the names of its seminar groups (0 to 20, distinct, each 1 to 80 UTF-16 units with no space at either end). The name is 1 to 160 UTF-16 units with no space at either end; the academic year is two consecutive years such as 2026/2027. A teacher who is not an administrator is 403. The same course (institution, academic year, name) sent again with the same content answers its id; with other content it is 409 conflict.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 8192,
    body: closed({
      name: Label(160),
      academicYear: Type.String({ pattern: `^[0-9]{4}/[0-9]{4}${END}` }),
      aiPolicy: AiPolicy,
      aiLevelKey: Type.Optional(AiLevelKey),
      holderId: Uuid,
      groups: Type.Array(Label(80), { maxItems: 20 }),
    }),
  },
  responses: [
    {
      status: 200,
      description: "the course",
      body: closed({
        id: LowerUuid,
        groups: Type.Array(closed({ id: LowerUuid, name: Type.String({ minLength: 1 }) })),
      }),
    },
  ],
  errors: [...MUTATION_ERRORS, error(409, "conflict")],
});

const GroupTeacher = closed({ id: LowerUuid, givenName: Name, familyName: Name });

export const courseGroupsGet = defineRoute({
  id: "institution.course-groups.get",
  method: "GET",
  path: "/api/v1/institution/courses/{courseId}/groups",
  inventory: "app/api/institution/courses/[courseId]/groups/route.ts",
  access: "course_teacher",
  summary:
    "The seminar groups of a course, for a teacher of its team or an administrator of its institution: by name (hr collation), then id, each with its open teachers (by family and given name, hr collation, then id) and the number of its open students; no student is named. A malformed course id is 422. Another institution's course and an unknown one are the same 403 (C-23).",
  request: { params: closed({ courseId: Uuid }) },
  responses: [
    {
      status: 200,
      description: "the groups, possibly none",
      body: closed({
        groups: Type.Array(
          closed({
            id: LowerUuid,
            name: Type.String({ minLength: 1 }),
            teachers: Type.Array(GroupTeacher),
            students: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
          }),
        ),
      }),
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(422, "invalid_input"),
    error(403, "forbidden"),
    error(503, "unavailable"),
  ],
});

export const courseGroupsPost = defineRoute({
  id: "institution.course-groups.post",
  method: "POST",
  path: "/api/v1/institution/courses/{courseId}/groups",
  inventory: "app/api/institution/courses/[courseId]/groups/route.ts",
  access: "course_teacher",
  summary:
    "The holder, a collaborator of the course team (C-7) or an administrator of the institution adds a seminar group: exactly {name}, 1 to 80 UTF-16 units with no space at either end, at most 1 KiB. A group of the same name answers its id; nothing is made twice. A student is 403.",
  request: {
    params: closed({ courseId: Uuid }),
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: closed({ name: Label(80) }),
  },
  responses: [{ status: 200, description: "the group", body: closed({ id: LowerUuid }) }],
  errors: [...MUTATION_ERRORS],
});

export const courseGroupTeachersPost = defineRoute({
  id: "institution.course-group-teachers.post",
  method: "POST",
  path: "/api/v1/institution/groups/{groupId}/teachers",
  inventory: "app/api/institution/groups/[groupId]/teachers/route.ts",
  access: "course_teacher",
  summary:
    "A teacher of the course team or an administrator of the institution assigns a confirmed teacher of the institution to a seminar group: exactly {teacherId}, at most 1 KiB. The teacher joins the course team through the group. assigned is false when they already teach the group. A teacher who is not confirmed is 422.",
  request: {
    params: closed({ groupId: Uuid }),
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: closed({ teacherId: Uuid }),
  },
  responses: [
    {
      status: 200,
      description: "assigned now or before",
      body: closed({ assigned: Type.Boolean() }),
    },
  ],
  errors: [...MUTATION_ERRORS],
});

// UGOVORI-API (Daniel 19. 11. 2026. 22:58, c.7023243284; N-02/N-03 zs-2 and
// zs-3, c.7020129951): the creation of an assignment names the course's groups
// it is for, its rule on outside tools and the AI mode "samo sažimanje". Each is
// optional, so a body without them keeps its meaning. The mounted route stores
// externalToolsAllowed and aiSummaryOnly on the assignment (SRV-ZAD-POSTAVKE,
// migration 20261219210000), and links groupIds to it in the same transaction
// (F4 wave 2 #5, institution.create_assignment_with_groups, migration
// 20261220800000: a replayed requestKey with another set of groups is 409).
const ASSIGNMENT_SETUP = {
  /** zs-2: the course's seminar groups it is for, distinct; absent or empty is the whole course. */
  groupIds: Type.Optional(
    Type.Array(Uuid, {
      maxItems: 20,
      description:
        "The course's seminar groups the assignment is for, each once in any case; absent or empty is the whole course. Stored with the assignment in one transaction: a group of another course, an unknown one or one named twice is 422 and nothing is stored; the same requestKey with other groups is 409.",
    }),
  ),
  /** zs-3 "vanjski alati": the student may use tools outside Ductura (A-14); absent is false. */
  externalToolsAllowed: Type.Optional(Type.Boolean()),
  /** zs-3 "samo sažimanje": the AI assistant only summarises; absent is false. */
  aiSummaryOnly: Type.Optional(Type.Boolean()),
};

export const courseAssignmentsPost = defineRoute({
  id: "institution.course-assignments.post",
  method: "POST",
  path: "/api/v1/institution/courses/{courseId}/assignments",
  inventory: "app/api/institution/courses/[courseId]/assignments/route.ts",
  access: "course_teacher",
  summary:
    "A teacher of the course creates and publishes an assignment (version 1) with its rules on AI tools (aiPolicy and aiPurposes, A-14): {requestKey} and the whole content, at most 90 000 bytes, sent as application/json (charset utf-8 only). requestKey is a UUID the client makes once per form, in the body so the generated client sends it. The same key with the same content answers the same id; with other content it is 409 conflict. A malformed course id or key, a tightening the course forbids, an AI purpose under a prohibited policy, wordMin above wordMax or an impossible date is 422. Publishing sends nothing to anyone (C-17): students see it in student.assignments.get. Optional: groupIds, the course's seminar groups it is for (absent or empty: the whole course); externalToolsAllowed (outside tools, absent false); aiSummaryOnly (the AI assistant only summarises, absent false). A group of another course or one named twice, and aiSummaryOnly under a prohibited policy or with any aiPurposes, are 422.",
  request: {
    params: closed({ courseId: Uuid }),
    contentType: "application/json",
    maxBodyBytes: 90_000,
    body: closed({
      requestKey: Uuid,
      ...ASSIGNMENT_CONTENT,
      ...ASSIGNMENT_SETUP,
      ...ASSIGNMENT_KIND,
      isPractice: Type.Optional(Type.Boolean({ default: false })),
    }),
  },
  responses: [{ status: 201, description: "created", body: closed({ id: LowerUuid }) }],
  errors: [...MUTATION_ERRORS, error(409, "conflict")],
});

// UGOVORI-API (Ductus#2028 c.7020597404, SRV-AV): the teacher's form for the
// next version (N-02/N-03, WEB-19) starts from the current one and sends its
// number as expectedVersion. No handler yet (CONTRACT_ONLY).
/** An instant as Date.toISOString writes it (what the server stores, in UTC). */
const IsoInstant = Type.String({
  pattern: `^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z${END}`,
});
/** The reads of this area: the session, the id, the relation (C-23), the database. */
const READ_ERRORS = [
  error(401, "unauthorized"),
  error(403, "forbidden"),
  error(422, "invalid_input"),
  error(404, "not_found"),
  error(503, "unavailable"),
] as const;

export const assignmentGet = defineRoute({
  id: "institution.assignment.get",
  method: "GET",
  path: "/api/v1/institution/assignments/{assignmentId}",
  inventory: "app/api/institution/assignments/[assignmentId]/route.ts",
  access: "course_teacher",
  summary:
    "The current version of an assignment, for a teacher of its course: its number and whole content as institution.assignment-versions.post takes it, instants as Date.toISOString writes them. groupIds, externalToolsAllowed and aiSummaryOnly are those of the creation, absent until the server stores them. Sec-Fetch-Site, when sent, other than same-origin is 403; a malformed id is 422; another course's assignment, an unknown one and any caller who is not a teacher of its course are the same 404 (C-23). A row the read cannot vouch for makes the whole answer 503.",
  request: { params: closed({ assignmentId: Type.String({ minLength: 1 }) }) },
  responses: [
    {
      status: 200,
      description: "the current version",
      body: closed({
        assignmentId: LowerUuid,
        courseId: LowerUuid,
        versionNo: Type.Integer({ minimum: 1, maximum: MAX_VERSION }),
        ...ASSIGNMENT_CONTENT,
        opensAt: IsoInstant,
        dueAt: IsoInstant,
        groupIds: Type.Optional(
          Type.Array(LowerUuid, {
            maxItems: 20,
            description:
              "The groups stored with the assignment at its creation (institution.assignment_groups); absent when it is for the whole course.",
          }),
        ),
        externalToolsAllowed: Type.Optional(Type.Boolean()),
        aiSummaryOnly: Type.Optional(Type.Boolean()),
        isPractice: Type.Optional(Type.Boolean()),
      }),
    },
  ],
  errors: [...READ_ERRORS],
});

// ARH-S9a (Ductus#2077 c.7949094351): the assignment of a mentorship has no course, so
// assignmentGet does not answer it. A route of its own keeps courseId required there.
export const mentorshipAssignmentGet = defineRoute({
  id: "mentorship.assignment.get",
  method: "GET",
  path: "/api/v1/mentorship-assignments/{assignmentId}",
  inventory: "app/api/mentorship-assignments/[assignmentId]/route.ts",
  access: "mentor_teacher",
  summary:
    "The current version of a mentorship's assignment, for the mentor of that open mentorship (a substitute while the substitution lasts): its number and whole content, as institution.assignment.get gives them for a course, without a course and groups. Sec-Fetch-Site, when sent, other than same-origin is 403; a malformed id is 422; a course's assignment, an ended mentorship's one, an unknown one and any caller who is not the mentor, the student included, are the same 404 (C-23). A row the read cannot vouch for makes the whole answer 503.",
  request: { params: closed({ assignmentId: Type.String({ minLength: 1 }) }) },
  responses: [
    {
      status: 200,
      description: "the current version",
      body: closed({
        assignmentId: LowerUuid,
        versionNo: Type.Integer({ minimum: 1, maximum: MAX_VERSION }),
        ...ASSIGNMENT_CONTENT,
        opensAt: IsoInstant,
        dueAt: IsoInstant,
        externalToolsAllowed: Type.Optional(Type.Boolean()),
        aiSummaryOnly: Type.Optional(Type.Boolean()),
        isPractice: Type.Optional(Type.Boolean()),
      }),
    },
  ],
  errors: [...READ_ERRORS],
});

// UGOVORI-API (Ductus#2028 c.7019844365, wweb18): whether the course has a
// code after the page is reloaded. The code is shown once, when issued (A-8),
// and only its hash is stored, so this read never carries it. A route of its
// own: a GET on the enrolment-code file would change an inventory file.
export const enrollmentCodeStateGet = defineRoute({
  id: "institution.enrollment-code-state.get",
  method: "GET",
  path: "/api/v1/institution/courses/{courseId}/enrollment-code/state",
  inventory: "app/api/institution/courses/[courseId]/enrollment-code/state/route.ts",
  access: "course_teacher",
  summary:
    "Whether the course has an enrolment code, for a teacher of the course: current is the code last issued and not revoked, with its validUntil (Date.toISOString), or null when none was issued or it was revoked. A current code past validUntil is still current: the client shows it as expired. The code itself is never sent (A-8). Sec-Fetch-Site, when sent, other than same-origin is 403; a malformed id is 422; another institution's course, an unknown one and any caller who is not a teacher of the course are the same 404 (C-23).",
  request: { params: closed({ courseId: Type.String({ minLength: 1 }) }) },
  responses: [
    {
      status: 200,
      description: "the state of the code",
      body: closed({ current: Type.Union([closed({ validUntil: IsoInstant }), Type.Null()]) }),
    },
  ],
  errors: [...READ_ERRORS],
});

// LOK-SRV-2 (Ductus#1091 c.6692590206 and c.6674850230, screens A-02 and
// A-03): the administrator's reads over institution.institution_courses,
// institution_academic_years and teacher_roles (server/institution). The
// database answers only a confirmed, unrevoked administrator of the session's
// institution; everyone else is the same 403. Handler:
// server/http/institution-reads.ts.

const AcademicYear = Type.String({ pattern: `^[0-9]{4}/[0-9]{4}${END}` });
const PersonName = Type.Union([closed({ givenName: Name, familyName: Name }), Type.Null()]);
const CoursePerson = closed({ personId: LowerUuid, name: PersonName });
const Students = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const ADMIN_READ_ERRORS = [
  error(401, "unauthorized"),
  error(403, "forbidden"),
  error(422, "invalid_input"),
  error(503, "unavailable"),
];

export const adminCoursesGet = defineRoute({
  id: "institution.admin-courses.get",
  method: "GET",
  path: "/api/v1/institution/admin/courses",
  inventory: "app/api/institution/admin/courses/route.ts",
  access: "institution_admin",
  summary:
    "The courses of the session's institution in one academic year (exactly one academicYear=YYYY/YYYY, the second year the first plus one), for its administrator: by name (hr collation), then id, each with its number of open students, its holder, its team and its groups (each with its open students and teachers); people by family and given name (hr collation), then id, those without a name last. No student is named. Any other query is 422; anyone who is not a confirmed administrator is 403.",
  request: {
    query: closed({ academicYear: AcademicYear }),
  },
  responses: [
    {
      status: 200,
      description: "the courses, possibly none",
      body: closed({
        academicYear: AcademicYear,
        courses: Type.Array(
          closed({
            courseId: LowerUuid,
            name: Type.String({ minLength: 1 }),
            students: Students,
            holder: Type.Union([CoursePerson, Type.Null()]),
            team: Type.Array(CoursePerson),
            groups: Type.Array(
              closed({
                groupId: LowerUuid,
                name: Type.String({ minLength: 1 }),
                students: Students,
                teachers: Type.Array(CoursePerson),
              }),
            ),
          }),
        ),
      }),
    },
  ],
  errors: ADMIN_READ_ERRORS,
});

export const academicYearsGet = defineRoute({
  id: "institution.academic-years.get",
  method: "GET",
  path: "/api/v1/institution/admin/academic-years",
  inventory: "app/api/institution/admin/academic-years/route.ts",
  access: "institution_admin",
  summary:
    "The academic years in which the session's institution has a course, newest first, for its administrator. No query; any query is 422. Anyone who is not a confirmed administrator is 403.",
  request: { query: Type.Object({}, { maxProperties: 0 }) },
  responses: [
    {
      status: 200,
      description: "the years, possibly none",
      body: closed({ years: Type.Array(AcademicYear) }),
    },
  ],
  errors: ADMIN_READ_ERRORS,
});

export const teacherRolesGet = defineRoute({
  id: "institution.teacher-roles.get",
  method: "GET",
  path: "/api/v1/institution/teachers",
  inventory: "app/api/institution/teachers/route.ts",
  access: "institution_admin",
  summary:
    "The teacher roles of the session's institution, for its administrator: pending (whom a role confirmation would confirm, with the time of an earlier revocation or null) and confirmed (with the time of confirmation and forReview, no current teacher right at the last login, D-200), each by family and given name (hr collation), then id, those without a name last. No time of the last login. No query; any query is 422. Anyone who is not a confirmed administrator is 403.",
  request: { query: Type.Object({}, { maxProperties: 0 }) },
  responses: [
    {
      status: 200,
      description: "the two lists, possibly empty",
      body: closed({
        pending: Type.Array(
          closed({
            personId: LowerUuid,
            name: PersonName,
            revokedAt: Type.Union([Instant, Type.Null()]),
          }),
        ),
        confirmed: Type.Array(
          closed({
            personId: LowerUuid,
            name: PersonName,
            confirmedAt: Instant,
            forReview: Type.Boolean(),
          }),
        ),
      }),
    },
  ],
  errors: ADMIN_READ_ERRORS,
});

// NF-A-UVOZ-NASTAVNIKA-SRV (orchestrator 6. 12. 2026., Ductus#2071): the administrator imports the
// institution's teachers from a CSV file, preview then confirmation, in the format of the roster
// import (institution.roster-imports.post: identifikator, ime, prezime). An imported person is a
// candidate: the AAI@EduHr identifier (hrEduPersonUniqueID; never an OIB or an e-mail address as
// identity) and a name, bound to the account that signs in with that identifier in the same
// institution. A candidate is no role: the administrator still confirms the teacher role
// (institution.role-confirmation.post). Who may: the SECURITY DEFINER RPCs
// institution.preview_teacher_import, confirm_teacher_import and teacher_import (migration
// 20261223540000), a confirmed administrator of the institution only. A confirmation is recorded
// in the admin log (teacher_import_confirmed, not yet published by institution.admin-actions.get).

/** Why a row is not imported: three from reading the file, one from the database. */
export const TEACHER_IMPORT_REASONS = [
  "invalid_identifier",
  "missing_name",
  "duplicate",
  "name_mismatch",
] as const;

const importLiterals = <T extends string>(values: readonly T[]) =>
  Type.Union(values.map((value) => Type.Literal(value)));
const ImportCount = Type.Integer({ minimum: 0, maximum: ROSTER_IMPORT_MAX_ROWS });
const IMPORT_CELLS = {
  line: Type.Integer({ minimum: 2 }),
  identifier: Type.String({ maxLength: 255 }),
  givenName: Type.String({ maxLength: 200 }),
  familyName: Type.String({ maxLength: 200 }),
};
const TeacherImportRow = Type.Union([
  closed({ ...IMPORT_CELLS, status: Type.Literal("new"), reason: Type.Null() }),
  closed({ ...IMPORT_CELLS, status: Type.Literal("already_imported"), reason: Type.Null() }),
  closed({
    ...IMPORT_CELLS,
    status: Type.Literal("unsuitable"),
    reason: importLiterals(TEACHER_IMPORT_REASONS),
  }),
]);

export const teacherImportsPost = defineRoute({
  id: "institution.teacher-imports.post",
  method: "POST",
  path: "/api/v1/institution/admin/teacher-imports",
  inventory: "app/api/institution/admin/teacher-imports/route.ts",
  access: "institution_admin",
  summary:
    "Step one of the import of the institution's teachers: the preview. Exactly {csv} as application/json, at most 256 KiB; csv the file's text, at most 200 000 UTF-16 units and 1000 rows after the header, in the format of institution.roster-imports.post (a header with identifikator (AAI@EduHr identifier, hrEduPersonUniqueID), ime and prezime in any case and order, other columns ignored, semicolon or comma, RFC 4180 quotes). Every row answers its line, its cells as the file has them (trimmed, identifier in lower case) and a status: new (to become a candidate), already_imported (a candidate of the institution already), or unsuitable with a reason (invalid_identifier, missing_name, duplicate of an earlier row, name_mismatch: an account of the institution with this identifier has another name). Nobody is imported. importId confirms it with institution.teacher-import-confirm.post until expiresAt (30 minutes). A file without the three columns is 422 roster_columns_missing, more rows than allowed 422 roster_too_many_rows, a quote left open 422 roster_malformed. Only an administrator of the institution (403 otherwise).",
  request: {
    contentType: "application/json",
    maxBodyBytes: 256 * 1024,
    body: closed({ csv: Type.String({ maxLength: ROSTER_IMPORT_MAX_CSV_LENGTH }) }),
  },
  responses: [
    {
      status: 200,
      description: "the preview; nobody imported",
      body: closed({
        importId: LowerUuid,
        expiresAt: IsoInstant,
        counts: closed({ new: ImportCount, alreadyImported: ImportCount, unsuitable: ImportCount }),
        rows: Type.Array(TeacherImportRow, { maxItems: ROSTER_IMPORT_MAX_ROWS }),
      }),
    },
  ],
  errors: [
    ...MUTATION_ERRORS,
    error(422, "roster_columns_missing"),
    error(422, "roster_too_many_rows"),
    error(422, "roster_malformed"),
  ],
});

export const teacherImportConfirmPost = defineRoute({
  id: "institution.teacher-import-confirm.post",
  method: "POST",
  path: "/api/v1/institution/admin/teacher-imports/{importId}/confirm",
  inventory: "app/api/institution/admin/teacher-imports/[importId]/confirm/route.ts",
  access: "institution_admin",
  summary:
    "Step two of the import of the institution's teachers: exactly {} as application/json. The administrator confirms a preview of institution.teacher-imports.post; its new rows become candidates, each bound to the account that signs in with its identifier in the institution (at its first sign-in, or already). A row that became a candidate meanwhile counts as alreadyImported. Confirmed again, by any administrator of the institution, it answers its first result with alreadyConfirmed true and imports nobody twice. A preview past its expiry is 410 import_expired; an import that is not the institution's is 404. Only an administrator of the institution (403 otherwise). The confirmation is an entry of the admin log.",
  request: { params: closed({ importId: Uuid }), ...EMPTY_BODY },
  responses: [
    {
      status: 200,
      description: "the result of the confirmation",
      body: closed({
        imported: ImportCount,
        alreadyImported: ImportCount,
        alreadyConfirmed: Type.Boolean(),
      }),
    },
  ],
  errors: [...MUTATION_ERRORS, error(404, "not_found"), error(410, "import_expired")],
});

export const teacherImportGet = defineRoute({
  id: "institution.teacher-import.get",
  method: "GET",
  path: "/api/v1/institution/admin/teacher-imports/{importId}",
  inventory: "app/api/institution/admin/teacher-imports/[importId]/route.ts",
  access: "institution_admin",
  summary:
    "One teacher import of the session's institution, for its administrator: when it was previewed, its number of rows, its confirmation (null before it) with the numbers imported and already imported (null before it), and the candidates it imported (none before the confirmation), by family and given name (hr collation), then identifier, each with personId, the account of the institution that signs in with its identifier, or null until its first sign-in. A candidate is no role. No query; any query is 422. An import of another institution and a missing one are the same 404; anyone who is not a confirmed administrator is 403.",
  request: {
    params: closed({ importId: Uuid }),
    query: Type.Object({}, { maxProperties: 0 }),
  },
  responses: [
    {
      status: 200,
      description: "the import and its candidates",
      body: closed({
        importId: LowerUuid,
        createdAt: IsoInstant,
        rowCount: ImportCount,
        confirmedAt: Type.Union([IsoInstant, Type.Null()]),
        imported: Type.Union([ImportCount, Type.Null()]),
        alreadyImported: Type.Union([ImportCount, Type.Null()]),
        candidates: Type.Array(
          closed({
            identifier: Type.String({ minLength: 3, maxLength: 255 }),
            givenName: Type.String({ minLength: 1, maxLength: 200 }),
            familyName: Type.String({ minLength: 1, maxLength: 200 }),
            personId: Type.Union([LowerUuid, Type.Null()]),
          }),
          { maxItems: ROSTER_IMPORT_MAX_ROWS },
        ),
      }),
    },
  ],
  errors: [...ADMIN_READ_ERRORS, error(404, "not_found")],
});

export const institutionRoutes = [
  coursesPost,
  assignmentVersionsPost,
  enrollmentCodePost,
  enrollmentCodeRevocationPost,
  studentRemovalPost,
  studentReturnPost,
  roleConfirmationPost,
  roleRevocationPost,
  adminCoursesPost,
  courseGroupsGet,
  courseGroupsPost,
  courseGroupTeachersPost,
  courseAssignmentsPost,
  assignmentGet,
  mentorshipAssignmentGet,
  assignmentGradeGet,
  enrollmentCodeStateGet,
  adminCoursesGet,
  academicYearsGet,
  teacherRolesGet,
  teacherImportsPost,
  teacherImportConfirmPost,
  teacherImportGet,
] as const;
