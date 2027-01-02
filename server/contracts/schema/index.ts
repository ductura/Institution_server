// The format every route contract is written in. This package imports only the
// schema library (TypeBox) and its own files, so any client can depend on it.
import { Type, type TObject, type TSchema, type TUnion } from "@sinclair/typebox";

import { messageKeyOf } from "./message-keys.ts";
import {
  SIGNED_IN_SECOND_FACTOR_CLASS_ENTRIES,
  type SecondFactorClass,
} from "./second-factor-class.ts";

export { characters } from "./characters.ts";
export { ERROR_MESSAGE_KEYS, messageKeyOf } from "./message-keys.ts";
export { Origin, ORIGIN_MAX_LENGTH } from "./origin.ts";
export {
  SECOND_FACTOR_CLASSES,
  SIGNED_IN_SECOND_FACTOR_CLASS_ENTRIES,
  type SecondFactorClass,
} from "./second-factor-class.ts";

/** Who may call a route. A declaration for clients and docs: the database still decides (RLS, RPC). */
export const ACCESS = [
  "anyone",
  "identity_provider",
  "signed_in",
  "student",
  "student_owner",
  "student_enrolled",
  "owner_or_course_teacher",
  "owner_or_mentor",
  "teacher",
  "course_teacher",
  "mentor_teacher",
  "institution_admin",
  // An account on the server's operator list with a confirmed second factor (step 8, /api/v1/ops).
  "operator",
] as const;
export type Access = (typeof ACCESS)[number];

export const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
export type Method = (typeof METHODS)[number];

export const API_PREFIX = "/api/v1";

/**
 * An error answer. `code` is the closed word on the wire, `key` the locales key
 * a client shows (ERROR_MESSAGE_KEYS); neither is ever a sentence. `body`
 * defaults to the problem body of `errorBody`; "none" means no body, "html" a
 * page for a browser navigation.
 */
export type ErrorSpec = {
  readonly status: number;
  readonly code: string;
  readonly key: string;
  readonly body?: TSchema | "none" | "html";
};

/** The binary media types a success can answer with. */
export type BinaryContentType =
  | "image/jpeg"
  /** SRV-USTANOVA-ZNAK: the display mark of an institution, PNG or WebP only (never SVG). */
  | "image/png"
  | "image/webp"
  /** GLASOVNI-KOMENTAR-SRV: a spoken comment as recorded, WebM, Ogg or MP4. */
  | "audio/webm"
  | "audio/ogg"
  | "audio/mp4"
  | "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  | "text/csv"
  /** PODUDARNOST-SRV: a sandboxed copy of a source page (SOURCE_COPY_POLICY). */
  | "text/html"
  /** STU-KALENDAR-VEZA: an iCalendar feed (RFC 5545). */
  | "text/calendar"
  | "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  | "application/vnd.openxmlformats-officedocument.presentationml.presentation"
  /** IZVOZ-ODT-SRV: OpenDocument Text, a ZIP. */
  | "application/vnd.oasis.opendocument.text"
  | "application/pdf";

export type SuccessSpec = {
  readonly status: number;
  readonly description: string;
  /** JSON body; omitted means no body, unless contentType names a binary one. */
  readonly body?: TSchema;
  /**
   * A binary body of this media type instead of JSON (SRV-1102: the JPEG of a
   * source proof; SRV-1310: the DOCX of a work). Such an answer has no `body` schema.
   */
  readonly contentType?: BinaryContentType | readonly BinaryContentType[];
  /** Response headers the caller relies on. */
  readonly headers?: readonly string[];
  readonly optionalHeaders?: readonly string[];
};

export type RequestSpec = {
  readonly params?: TObject;
  readonly query?: TObject;
  /**
   * A closed object, or a union of closed objects when a path parameter picks
   * the body (collaboration.comments.post {action}).
   */
  readonly body?: TObject | TUnion<TObject[]>;
  /**
   * multipart/form-data (SRV-1102): `body` names the form fields; a field with
   * `contentMediaType` is a file part holding those bytes. The two report types
   * (SIG-OTPORNOST-SRV) carry JSON a browser writes; their routes have no
   * `body` schema and read it leniently.
   */
  readonly contentType?:
    | "application/json"
    | "application/x-www-form-urlencoded"
    | "multipart/form-data"
    | "application/reports+json"
    | "application/csp-report";
  readonly maxBodyBytes?: number;
};

export type RouteContract = {
  /** Stable operation id, `<area>.<name>.<method>`. */
  readonly id: string;
  readonly method: Method;
  /** Full path under /api/v1, parameters as {name}. */
  readonly path: string;
  /** The Ductus file this route is carried over from (route inventory). */
  readonly inventory: string;
  readonly access: Access;
  readonly summary: string;
  /** Optional longer text; a change of it is not a breaking change (an annotation). */
  readonly description?: string;
  readonly request: RequestSpec;
  readonly responses: readonly SuccessSpec[];
  readonly errors: readonly ErrorSpec[];
};

/** The signed_in route ids of these classes in SIGNED_IN_SECOND_FACTOR_CLASS_ENTRIES. */
function signedInIdsOfClass(...classes: readonly SecondFactorClass[]): ReadonlySet<string> {
  return new Set(
    SIGNED_IN_SECOND_FACTOR_CLASS_ENTRIES.filter(([, c]) => classes.includes(c)).map(([id]) => id),
  );
}

/**
 * Routes declared signed_in that give a confirmed administrator of the
 * institution what no other account of it gets: the institution's action
 * record and its CSV extract, the data exports of students, the inbox of
 * problem reports, the network tools, the infrastructure views, the
 * institution's settings, mentor substitutions and thesis forms. The
 * second-factor gate covers them as it covers the institution_admin routes; it asks for the factor only of an account that
 * must hold one, so a clerk, a network engineer or a student is answered as
 * before. Derived from the classes "admin" and "admin_and_teacher" of
 * SIGNED_IN_SECOND_FACTOR_CLASS_ENTRIES, where every signed_in route has its
 * class (second-factor-class.ts, second-factor-gate.test.ts).
 */
export const SIGNED_IN_ADMIN_ROUTE_IDS: ReadonlySet<string> = signedInIdsOfClass(
  "admin",
  "admin_and_teacher",
);

/**
 * signed_in routes whose contract names an administrator and that the gate
 * leaves open, each with why. Each is classified outside the administrator's
 * setting in SIGNED_IN_SECOND_FACTOR_CLASS_ENTRIES.
 */
export const SIGNED_IN_ADMIN_EXEMPT: ReadonlyMap<string, string> = new Map([
  ["auth.second-factor.get", "the caller's own factor state; the way to the factor"],
  ["auth.totp-enrolment.post", "enrolling the factor itself"],
  ["institution.student-data-exports.post", "a clerk only; the contract refuses an administrator"],
  ["mentorship.mentor-changes.list.get", "the student's own notifications"],
  ["mentorship.substitute-notices.list.get", "the student's own notifications"],
  ["notifications.institution-announcements.list.get", "the caller's own notifications"],
  ["messages.conversation-messages.get", "a member's own conversation"],
  ["messages.mute.post", "a member's own mute of their own conversation"],
  ["app-admin.me.get", "the application administrator, an account outside the institution"],
  [
    "app-admin.lekta-faculty-requests.get",
    "the application administrator, an account outside the institution",
  ],
  [
    "app-admin.lekta-editor-repair.get",
    "the application administrator, an account outside the institution",
  ],
  ["lekta.editor-repair.get", "one switch of the caller's own faculty, read by any account"],
  [
    "ops.aps-sign-in.get",
    "the operator, with its own security-key check; refuses an administrator",
  ],
]);

/** Whether the second-factor gate covers a route of this access and id. */
export function needsSecondFactorRoute(route: Pick<RouteContract, "access" | "id">): boolean {
  return (
    route.access === "institution_admin" ||
    (route.access === "signed_in" && SIGNED_IN_ADMIN_ROUTE_IDS.has(route.id))
  );
}

/** The accesses of a teacher's route (course, mentor, or a work's owner or its teacher). */
const TEACHER_ACCESS: ReadonlySet<Access> = new Set<Access>([
  "teacher",
  "course_teacher",
  "mentor_teacher",
  "owner_or_course_teacher",
  "owner_or_mentor",
]);

/**
 * Routes declared signed_in that give a teacher or a mentor content of
 * students or of their course: the course's action record, the download of a
 * supervised work, the practice placements, entries and signoffs of mentored
 * students, the teacher's notifications of works, objections, deadline
 * requests, messages and slots, and mentor substitutions. The teacher setting
 * gates them as it gates the routes of a teacher's access; it asks for the
 * factor only of a confirmed teacher while the setting is ON, so a student is
 * answered as before. Derived from the classes "teacher" and
 * "admin_and_teacher" of SIGNED_IN_SECOND_FACTOR_CLASS_ENTRIES, where every
 * signed_in route has its class (second-factor-class.ts,
 * second-factor-gate.test.ts; private findings 133, 134 and 135). Every route
 * of SIGNED_IN_ADMIN_ROUTE_IDS not on this list is in SIGNED_IN_TEACHER_EXEMPT.
 */
export const SIGNED_IN_TEACHER_ROUTE_IDS: ReadonlySet<string> = signedInIdsOfClass(
  "teacher",
  "admin_and_teacher",
);

/**
 * signed_in routes whose contract names a teacher or a mentor and that the
 * teacher setting leaves open, each with why. Each is classified outside the
 * teacher setting in SIGNED_IN_SECOND_FACTOR_CLASS_ENTRIES.
 */
export const SIGNED_IN_TEACHER_EXEMPT: ReadonlyMap<string, string> = new Map([
  ["auth.second-factor.get", "the caller's own factor state; the way to the factor"],
  ["auth.totp-enrolment.post", "enrolling the factor itself"],
  ["teacher.access.get", "whether the teacher pages may open; no content"],
  [
    "lti.launch-claim.post",
    "the caller's own LTI launch, for a student as for a teacher; it opens nothing (C-23)",
  ],
  ["profile.staff-affiliation.get", "the caller's own staff affiliation"],
  ["profile.upcoming-deadlines.get", "the caller's own deadlines as a student"],
  ["push.preferences.get", "the caller's own push switches"],
  ["push.preferences.put", "the caller's own push switches"],
  ["notifications.archive.post", "the caller's own notification, already read through a list"],
  ["notifications.restore.post", "the caller's own notification, already read through a list"],
  ["notifications.snooze.post", "the caller's own notification, already read through a list"],
  [
    "notifications.institution-announcements.list.get",
    "the institution's announcements, the same for every account it names",
  ],
  ["student.my-assignments.get", "the caller's own assignments as a student"],
  ["student.assignment-progress.get", "the caller's own works as a student"],
  ["student.mentored-assignments.get", "the caller's own mentored works as a student"],
  ["student.archive.get", "the caller's own works as a student"],
  ["student.materials.list.get", "the materials of the caller's own courses as a student"],
  ["mentorship.mentor-changes.list.get", "the student's own notifications"],
  ["mentorship.substitute-notices.list.get", "the student's own notifications"],
  ["notifications.mentorship-opened.list.get", "the student's own notifications"],
  ["notifications.returned-for-revision.list.get", "the student's own notifications"],
  ["notifications.course-announcements.list.get", "the student's own notifications"],
  ["infrastructure.permission.get", "not a teacher's read; the administrator's gate covers it"],
  ["app-admin.me.get", "the application administrator, an account outside the institution"],
  ["profile.isvu-sync.get", "the caller's own ISVU sync state"],
  ["student.assignments.get", "the caller's own assignments as a student"],
  ["student.enrollments.get", "the caller's own courses as a student"],
  ["student.enrollments.post", "the caller's own enrolment as a student"],
  ["institution.enrollments.post", "the caller's own enrolment as a student"],
  ["notifications.questionnaires.list.get", "the student's own notifications"],
  ["student.action-log.get", "the record about the caller's own account"],
  ["ops.action-log.get", "the operator, with its own security-key check"],
  ["institution.action-log.get", "an administrator only; the administrator's gate covers it"],
  [
    "institution.action-log-export.get",
    "an administrator only; the administrator's gate covers it",
  ],
  [
    "institution.student-data-exports.get",
    "a clerk or an administrator, else the caller's own; the administrator's gate covers it",
  ],
  [
    "institution.student-data-export-students.get",
    "a clerk or an administrator, else the caller's own; the administrator's gate covers it",
  ],
  ["institution.thesis-forms.get", "the faculty's published forms, the same for every account"],
  [
    "app-admin.lekta-editor-repair.put",
    "the application administrator's change; the administrator's gate covers it",
  ],
  [
    "institution.legal-addendum-decision.post",
    "the platform lawyer's decision on a legal addendum; the administrator's gate covers it",
  ],
  [
    "institution.legal-addendum-proposals.get",
    "the platform lawyer's list of open legal addendum proposals; the administrator's gate covers it",
  ],
  // Private finding 135: a member's own conversations and inbox, the same for
  // every role; whether a teacher's conversations join the teacher setting is
  // the owner's decision, and until then they stay open, named here.
  ["messages.conversations.get", "the caller's own conversations, of any role"],
  ["messages.conversations.post", "the caller's own new conversation, of any role"],
  ["messages.conversation-messages.get", "a member's own conversation, of any role"],
  ["messages.conversation-messages.post", "a member's own conversation, of any role"],
  ["messages.read.post", "a member's own read state of their own conversation"],
  ["messages.mute.post", "a member's own mute of their own conversation"],
  ["messages.archive.post", "a member's own archive of their own conversation"],
  [
    "notifications.conversation-messages.list.get",
    "the caller's own notifications of their own conversations; identifiers, no text",
  ],
  ["notifications.list.get", "the caller's own inbox, of any role"],
  ["profile.away.put", "the caller's own away period"],
  ["support.my-problem-reports.get", "the caller's own problem reports"],
  ["support.network-tools.get", "a network engineer or an administrator, not a teacher"],
  ["support.network-tool-runs.post", "a network engineer or an administrator, not a teacher"],
  ["infrastructure.metrics.get", "a network engineer or an administrator, not a teacher"],
]);

/**
 * Teacher routes the teacher setting gates with their own refusal, not a
 * problem body: evidence.replay.post and evidence.replay-authors.post answer {status: "forbidden"},
 * {status: "unauthenticated"} and {status: "unavailable", stage: "context"}
 * (server/http/second-factor-gate.ts), so its contract keeps its own 403.
 */
export const TEACHER_ROUTE_IDS_OWN_REFUSAL: ReadonlySet<string> = new Set([
  "evidence.replay.post",
  "evidence.replay-authors.post",
]);

/** Whether the teacher setting gates a route of this access and id at all. */
function teacherSettingCovers(route: Pick<RouteContract, "access" | "id">): boolean {
  return (
    TEACHER_ACCESS.has(route.access) ||
    (route.access === "signed_in" && SIGNED_IN_TEACHER_ROUTE_IDS.has(route.id))
  );
}

/**
 * Whether the teacher setting ("teachers must use two-step sign-in") gates a
 * route of this access and id with the route's 403 forbidden and its reason:
 * a teacher's route or one of SIGNED_IN_TEACHER_ROUTE_IDS, but not one of
 * TEACHER_ROUTE_IDS_OWN_REFUSAL. The gate asks for the factor only while the
 * institution has the setting ON and the account is a confirmed teacher.
 */
export function needsTeacherSecondFactorRoute(
  route: Pick<RouteContract, "access" | "id">,
): boolean {
  return teacherSettingCovers(route) && !TEACHER_ROUTE_IDS_OWN_REFUSAL.has(route.id);
}

/** Whether the teacher setting gates a route with its own refusal (TEACHER_ROUTE_IDS_OWN_REFUSAL). */
export function needsTeacherSecondFactorOwnRefusal(
  route: Pick<RouteContract, "access" | "id">,
): boolean {
  return teacherSettingCovers(route) && TEACHER_ROUTE_IDS_OWN_REFUSAL.has(route.id);
}

function isPlainForbidden(e: ErrorSpec): boolean {
  return (
    e.status === 403 &&
    e.code === "forbidden" &&
    JSON.stringify(e.body) === JSON.stringify(errorBody("forbidden", 403))
  );
}

/**
 * A route contract as written. A route the second-factor gate covers (an
 * institution administrator's route, or one of SIGNED_IN_ADMIN_ROUTE_IDS) gets
 * ADMIN_FORBIDDEN in place of its plain 403 forbidden, so every such route
 * declares the second-factor reason its gate may answer (server/http/second-factor-gate.ts).
 * A teacher's route (needsTeacherSecondFactorRoute) gets it the same way.
 */
export function defineRoute<const R extends RouteContract>(route: R): R {
  if (!needsSecondFactorRoute(route) && !needsTeacherSecondFactorRoute(route)) return route;
  const forbidden = route.errors.filter((e) => e.status === 403 && e.code === "forbidden");
  // A route that declared no 403 forbidden gains ADMIN_FORBIDDEN: the one 403
  // the contract guard lets a route gain (SECOND_FACTOR_REFUSAL in breaking.ts,
  // the owner's decision of 18 December 2026).
  if (forbidden.length === 0) return { ...route, errors: [...route.errors, ADMIN_FORBIDDEN] };
  // A route built from one already defined carries ADMIN_FORBIDDEN already.
  if (forbidden.length === 1 && forbidden[0] === ADMIN_FORBIDDEN) return route;
  if (forbidden.length !== 1 || !isPlainForbidden(forbidden[0]!))
    throw new Error(`${route.id}: no single plain 403 forbidden`);
  return {
    ...route,
    errors: route.errors.map((e) => (e === forbidden[0] ? ADMIN_FORBIDDEN : e)),
  };
}

export function error(status: number, code: string, body?: ErrorSpec["body"]): ErrorSpec {
  return { status, code, key: messageKeyOf(code), body: body ?? errorBody(code, status) };
}

/**
 * A request id: a lowercase UUID v4 the server makes for each request
 * (server/http/request-id.ts). It never comes from the client.
 */
export const REQUEST_ID_PATTERN =
  "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$";

/**
 * The problem fields of an error answer (S-1L.3, DAN-789): the code, the
 * locales key, the HTTP status and the request id. The server sends all four
 * on every JSON error; v1 declares them optional because its guard
 * (breaking.ts) allows only optional new response fields.
 */
export function problemFields(code: string, status: number) {
  return {
    code: Type.Optional(Type.Literal(code)),
    messageKey: Type.Optional(Type.Literal(messageKeyOf(code))),
    status: Type.Optional(Type.Literal(status)),
    requestId: Type.Optional(Type.String({ pattern: REQUEST_ID_PATTERN })),
  };
}

/**
 * The default error body: the closed word `error` (v1) and the problem fields.
 * `error` is required and a const, so several errors of one status form a
 * oneOf discriminated by the code (DAN-791, breaking.ts discriminatorOf).
 */
export function errorBody(code: string, status: number): TObject {
  return Type.Object(
    { error: Type.Literal(code), ...problemFields(code, status) },
    { additionalProperties: false },
  );
}

/** Closed object: no key outside the schema. */
export function closed<P extends Parameters<typeof Type.Object>[0]>(properties: P) {
  return Type.Object(properties, { additionalProperties: false });
}

/**
 * IDE-2FA-SRV-PROVEDBA: why a route of an institution's administrator refused
 * an administrator whose session has no confirmed second factor. The 403
 * stays `forbidden` (a new code on an existing route would break v1 clients);
 * the reason says which step the client asks for, and reasonKey names its
 * text in the server's catalogue (locales, adminSettings).
 */
// Pairs, not object keys, so the snake_case reasons stay values (naming-convention).
export const SECOND_FACTOR_REASONS = [
  // A factor exists: confirm it in this session (TOTP code or security key).
  ["second_factor_required", "adminSettings.secondFactorRequired"],
  // No factor yet: enrol one (TOTP or a security key) first.
  ["second_factor_enrolment_required", "adminSettings.secondFactorEnrolmentRequired"],
] as const;
export type SecondFactorReason = (typeof SECOND_FACTOR_REASONS)[number][0];
export type SecondFactorReasonKey = (typeof SECOND_FACTOR_REASONS)[number][1];

/** The catalogue key of a reason's text. */
export function secondFactorReasonKey(reason: SecondFactorReason): SecondFactorReasonKey {
  return SECOND_FACTOR_REASONS.find(([code]) => code === reason)![1];
}

/** A 403 forbidden with the optional second-factor reason; the description says when it is set. */
function secondFactorForbidden(description: string): ErrorSpec {
  return {
    status: 403,
    code: "forbidden",
    key: messageKeyOf("forbidden"),
    body: Type.Object(
      {
        error: Type.Literal("forbidden"),
        ...problemFields("forbidden", 403),
        reason: Type.Optional(
          Type.Union(
            SECOND_FACTOR_REASONS.map(([reason]) => Type.Literal(reason)),
            { description },
          ),
        ),
        reasonKey: Type.Optional(
          Type.Union(
            SECOND_FACTOR_REASONS.map(([, key]) => Type.Literal(key)),
            { description: "The key of the reason's text in the server's catalogue (locales)." },
          ),
        ),
      },
      { additionalProperties: false },
    ),
  };
}

/** The 403 forbidden of an administrator's or a teacher's route, with the optional second-factor reason. */
export const ADMIN_FORBIDDEN: ErrorSpec = secondFactorForbidden(
  "Only for an administrator, or a teacher of an institution that asks teachers for two-step sign-in, whose session has no confirmed second factor: second_factor_enrolment_required when none is enrolled yet, second_factor_required otherwise.",
);

/**
 * OC-85: the 403 forbidden of a route outside the second-factor gate that asks
 * for a fresh confirmation (FRESH_SECOND_FACTOR_ROUTE_IDS).
 */
export const FRESH_FORBIDDEN: ErrorSpec = secondFactorForbidden(
  "Only for a person with an active second factor whose last confirmation in this session is older than 15 minutes: second_factor_required. second_factor_enrolment_required for a teacher whose institution asks teachers for two-step sign-in and who has none enrolled yet.",
);

/**
 * OC-85: the sensitive actions that ask a person with an active second factor
 * for a confirmation at most 15 minutes old, before the handler runs
 * (server/http/fresh-second-factor.ts). A change of a grade already published
 * (teacher.work-grade.put) asks for it too, in the database, which alone knows
 * whether the grade is published.
 */
export const FRESH_SECOND_FACTOR_ROUTE_IDS: ReadonlySet<string> = new Set([
  "student.evidence-export.get",
  "teacher.work-conclusion-export.get",
  "institution.deletion-request-approve.post",
]);
