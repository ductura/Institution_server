import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

// SRV-ADMIN-1 (NF-7 OA-3; owner decision 23. 11. 2026., item 4): the log of
// what administrators and operators did in the caller's institution, for a
// confirmed administrator, read only (app.admin_action_log, migration
// 20261215100100). A row says when, in which role, what kind of action, about
// which role (for a role action) and the outcome; it never names a person, a
// student, a work, a case or a request. The rows come from records that are
// only ever appended, so an entry is never changed or removed.
//
// NF-A-DNEVNIK-IMENA-SRV (orchestrator 6. 12. 2026., Ductus#2064): an entry
// also says who acted (actorName, the name of the administrator's or clerk's
// account; null for the operator and for an account without a name), while
// the subject of the action stays unnamed. institution.admin-actions.page.get
// reads the same log by pages, filtered by kind of action and period; the
// first route keeps its contract (a new query parameter would break it) and
// only gains the optional actorName.

/** The most entries one answer carries, newest first; `truncated` says more exist. */
export const ADMIN_ACTIONS_PAGE = 500;

export const ADMIN_ACTION_KINDS = [
  "role_confirmed",
  "role_revoked",
  "rule_published",
  "threshold_changed",
  "hold_placed",
  "hold_released",
  "export_requested",
  "export_approved",
] as const;

/**
 * ARH-S9d: every kind the log holds. The published kinds are closed (a new
 * value in an answer breaks a client that reads it strictly), so the whole
 * list is read at institution.admin-actions-second.page.get.
 */
export const ADMIN_ACTION_KINDS_SECOND = [
  ...ADMIN_ACTION_KINDS,
  "roster_import_confirmed",
  "tool_repair_completed",
  "mentorship_transferred",
  "teacher_import_confirmed",
  "institution_announcement_sent",
  "person_offboarded",
  "role_expiry_set",
  "role_expiry_cleared",
  "thesis_stage_changed",
  "thesis_form_changed",
  "problem_report_status_changed",
  "institution_setting_changed",
  "course_group_created",
  "course_group_teacher_assigned",
  "mentor_substitution_ended",
  "course_setting_changed",
] as const;

export const ADMIN_ACTOR_ROLES = ["institution_admin", "registry_clerk", "operator"] as const;

export const ADMIN_SUBJECT_ROLES = [
  "teacher",
  "institution_admin",
  "network_engineer",
  "registry_clerk",
] as const;

/** Entries on one page of institution.admin-actions.page.get, newest first. */
export const ADMIN_ACTIONS_PAGE_SIZE = 50;

/** The highest page number a query may name (page × size stays far below any limit). */
export const ADMIN_ACTIONS_MAX_PAGE = 99_999;

/** given_name, a space and family_name of identity.person_name (each 1–255). */
export const ADMIN_ACTOR_NAME_MAX = 511;

/** The shortest and the longest part of a name the second page filters by. */
export const ADMIN_ACTOR_NAME_QUERY_MIN = 2;
export const ADMIN_ACTOR_NAME_QUERY_MAX = 100;

const literals = <T extends string>(values: readonly T[]) =>
  Type.Union(values.map((value) => Type.Literal(value)));

/** Date.toISOString of a finite instant. */
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });

/**
 * Who acted: the given and family name of the account, as the identity
 * provider released them at its last login; null for the operator (who acts
 * through the operator procedure, not an account) and for an account without
 * a name. Never the subject of the action.
 */
const ActorName = Type.Union([
  Type.String({ minLength: 3, maxLength: ADMIN_ACTOR_NAME_MAX }),
  Type.Null(),
]);

const entryFields = {
  at: Instant,
  actorRole: literals(ADMIN_ACTOR_ROLES),
  action: literals(ADMIN_ACTION_KINDS),
  /** The role a role action is about; null for any other action. */
  subjectRole: Type.Union([literals(ADMIN_SUBJECT_ROLES), Type.Null()]),
  /** Only actions that took effect are recorded; a refused attempt leaves no row. */
  outcome: Type.Literal("completed"),
};

export const AdminActionEntry = closed({
  ...entryFields,
  /** Since 1.260.0; see ActorName. */
  actorName: Type.Optional(ActorName),
});

/** An entry of a page: actorName is always there. */
export const AdminActionPageEntry = closed({ ...entryFields, actorName: ActorName });

/** An entry of the second page route: any kind the log holds. */
export const AdminActionSecondPageEntry = closed({
  ...entryFields,
  action: literals(ADMIN_ACTION_KINDS_SECOND),
  /**
   * The role the action is about: for role_confirmed, role_revoked,
   * role_expiry_set, role_expiry_cleared, mentorship_transferred and
   * teacher_import_confirmed; null for any other action.
   */
  subjectRole: Type.Union([literals(ADMIN_SUBJECT_ROLES), Type.Null()]),
  actorName: ActorName,
});

export const adminActionsGet = defineRoute({
  id: "institution.admin-actions.get",
  method: "GET",
  path: "/api/v1/institution/admin-actions",
  inventory: "app/api/institution/admin-actions/route.ts",
  access: "institution_admin",
  summary:
    "The log of administrator and operator actions in the caller's institution, newest first, at most 500 (truncated says more exist): roles confirmed or revoked, rules published, thresholds changed, legal holds placed or released, data exports requested or approved. Each entry has the time, the acting role, the kind of action, the role it concerns and the outcome, and no person, student, work or case. Read only; a caller who is not a confirmed administrator is 403.",
  request: { query: Type.Object({}, { maxProperties: 0 }) },
  responses: [
    {
      status: 200,
      description: "the log, possibly empty",
      body: closed({
        entries: Type.Array(AdminActionEntry, { maxItems: ADMIN_ACTIONS_PAGE }),
        truncated: Type.Boolean(),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const adminActionsPageGet = defineRoute({
  id: "institution.admin-actions.page.get",
  method: "GET",
  path: "/api/v1/institution/admin-actions/page",
  inventory: "app/api/institution/admin-actions/page/route.ts",
  access: "institution_admin",
  summary:
    "One page of the log of administrator and operator actions in the caller's institution, newest first, 50 entries a page: the same entries as institution.admin-actions.get, each with actorName, the name of the account that acted (null for the operator and for an account without a name); the student, work, case or role holder an action concerns is never named. Optional query: action (one kind of action), since and until (an instant as Date.toISOString; since inclusive, until exclusive, since before until) and page (1 to 99999, default 1). total counts the entries that match, so the pages are ceil(total / pageSize). A page after the last is 404 (page 1 of an empty log is 200 with no entries); a repeated, unknown or malformed parameter, or since not before until, is 422. Read only; a caller who is not a confirmed administrator is 403.",
  request: {
    query: closed({
      action: Type.Optional(literals(ADMIN_ACTION_KINDS)),
      since: Type.Optional(Instant),
      until: Type.Optional(Instant),
      page: Type.Optional(Type.String({ pattern: "^[1-9]\\d{0,4}$" })),
    }),
  },
  responses: [
    {
      status: 200,
      description:
        "one page of the log, possibly empty. Only these eight kinds of action are here; every kind the log holds is read from institution.admin-actions-second.page.get.",
      body: closed({
        entries: Type.Array(AdminActionPageEntry, { maxItems: ADMIN_ACTIONS_PAGE_SIZE }),
        page: Type.Integer({ minimum: 1, maximum: ADMIN_ACTIONS_MAX_PAGE }),
        pageSize: Type.Literal(ADMIN_ACTIONS_PAGE_SIZE),
        total: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const adminActionsSecondPageGet = defineRoute({
  id: "institution.admin-actions-second.page.get",
  method: "GET",
  path: "/api/v1/institution/admin-actions-v2/page",
  inventory: "app/api/institution/admin-actions-v2/page/route.ts",
  access: "institution_admin",
  summary:
    "One page of the whole log of administrator and operator actions in the caller's institution, newest first, 50 entries a page: institution.admin-actions.page.get with every kind of action the log holds. Beside its eight kinds: a confirmed import of a roster or of teachers, a completed repair of the network tools, a transfer of mentorships, an announcement to the institution, an offboarding, the end date of a role given or taken away, a thesis moved to another stage or its form changed by the study office, the status of a problem report, a setting of the institution or of a course, a course group created or given a teacher, and a mentor's substitution ended by an administrator. Each entry has the time, the acting role, the kind of action, the role it concerns (or null), the outcome and actorName, the name of the account that acted (null for the operator and for an account without a name); the person, student, work, course, case, setting or value an action concerns is never named. Optional query: action (one kind of action), since and until (an instant as Date.toISOString; since inclusive, until exclusive, since before until), actorRole (the acting role), actorName (a part of the name of the account that acted, 2 to 100 characters, compared without regard to case and diacritics; it is literal text, so %, _ and \\ stand for themselves, and an entry whose actorName is null never matches) and page (1 to 99999, default 1). Filters combine. total counts the entries that match, so the pages are ceil(total / pageSize). A page after the last is 404 (page 1 of an empty log is 200 with no entries); a repeated, unknown or malformed parameter, since not before until, or an actorName with a control character or with fewer than two characters beside spaces and diacritical marks, is 422. Read only; a caller who is not a confirmed administrator is 403.",
  request: {
    query: closed({
      action: Type.Optional(literals(ADMIN_ACTION_KINDS_SECOND)),
      actorRole: Type.Optional(literals(ADMIN_ACTOR_ROLES)),
      actorName: Type.Optional(
        Type.String({
          minLength: ADMIN_ACTOR_NAME_QUERY_MIN,
          maxLength: ADMIN_ACTOR_NAME_QUERY_MAX,
        }),
      ),
      since: Type.Optional(Instant),
      until: Type.Optional(Instant),
      page: Type.Optional(Type.String({ pattern: "^[1-9]\\d{0,4}$" })),
    }),
  },
  responses: [
    {
      status: 200,
      description: "one page of the log, possibly empty",
      body: closed({
        entries: Type.Array(AdminActionSecondPageEntry, { maxItems: ADMIN_ACTIONS_PAGE_SIZE }),
        page: Type.Integer({ minimum: 1, maximum: ADMIN_ACTIONS_MAX_PAGE }),
        pageSize: Type.Literal(ADMIN_ACTIONS_PAGE_SIZE),
        total: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const adminActionLogRoutes = [
  adminActionsGet,
  adminActionsPageGet,
  adminActionsSecondPageGet,
] as const;
