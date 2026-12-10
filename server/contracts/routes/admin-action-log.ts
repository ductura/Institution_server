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
  /** Since 1.259.0; see ActorName. */
  actorName: Type.Optional(ActorName),
});

/** An entry of a page: actorName is always there. */
export const AdminActionPageEntry = closed({ ...entryFields, actorName: ActorName });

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
      description: "one page of the log, possibly empty",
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

export const adminActionLogRoutes = [adminActionsGet, adminActionsPageGet] as const;
