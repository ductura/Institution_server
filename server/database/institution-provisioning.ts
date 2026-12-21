import type { Pool } from "pg";
import type { WithActor } from "./with-actor.ts";

// Provisioning of an institution instance (contract Ductus#2028 c.6993786629
// §2, version 2 of ARH-B5): the port of identity.aps_create_institution and
// identity.provisioned_institution. aps_create_institution is the internal
// entry into identity.create_institution, the one domain function the
// operator's /api/v1/ops path also goes through (migration
// ..._institution_registry.sql): the same validation and the same
// log row, with source 'aps'. Only the internal routes call it, over the
// ductus_auth login (the server-to-server pool, as the back-channel logout);
// the web process login (ductus_app) never holds either function.

/** The seats per role, in the words of the contract. */
export type InstitutionSeats = {
  readonly student: number;
  readonly teacher: number;
  readonly network_engineer: number;
  readonly institution_admin: number;
};

export type InstitutionProvisionInput = {
  /** The account id of the operator on whose behalf the institution is made. */
  readonly operatorSubject: string;
  readonly slug: string;
  readonly displayName: string;
  readonly aaiHomeOrg: string;
  readonly oidcIssuer: string;
  readonly seats: InstitutionSeats;
  /** The operator's request reference, as on /api/v1/ops. */
  readonly requestRef: string;
};

/** Why identity.institution_operator refuses an operatorSubject: the DETAIL of its ZD403. */
export const OPERATOR_REFUSAL_CAUSES = ["no_account", "not_operator", "application_admin"] as const;
export type OperatorRefusalCause = (typeof OPERATOR_REFUSAL_CAUSES)[number];

/**
 * `created` 201 and `existing` 200 (the same data again) carry the id;
 * `slug_taken` and `domain_taken` are 409, `invalid` input the database
 * refuses (ZD422) and `invalid_request` a request reference it refuses, both
 * 400; `forbidden` an operatorSubject that is no operator in force, has no
 * account or is an application administrator (ZD403), 403. Its cause is for
 * this server's own record, never for the caller; null when the database names
 * none of the known ones.
 */
export type InstitutionProvisionOutcome =
  | { readonly outcome: "created" | "existing"; readonly institutionId: string }
  | {
      readonly outcome: "slug_taken" | "domain_taken" | "invalid" | "invalid_request";
    }
  | { readonly outcome: "forbidden"; readonly cause: OperatorRefusalCause | null };

export type ProvisionedInstitution = {
  readonly institutionId: string;
  readonly slug: string;
  readonly displayName: string;
  readonly aaiHomeOrg: string;
  readonly oidcIssuer: string;
  readonly seats: InstitutionSeats;
};

export type InstitutionProvisioning = {
  provision(input: InstitutionProvisionInput): Promise<InstitutionProvisionOutcome>;
  /** The institution of `slug` when it takes logins, else null. */
  read(slug: string): Promise<ProvisionedInstitution | null>;
};

// The role check runs in the same statement, before the function, as in
// open-session.ts: a plain login of ductus_auth, never of ductus_app, without
// SUPERUSER or BYPASSRLS. The CASE stops the call otherwise.
const IS_AUTH_LOGIN = `(SELECT NOT r.rolsuper AND NOT r.rolbypassrls
          AND pg_catalog.pg_has_role(r.oid, 'ductus_auth', 'USAGE')
          AND NOT pg_catalog.pg_has_role(r.oid, 'ductus_app', 'MEMBER')
     FROM pg_catalog.pg_roles r
    WHERE r.rolname = session_user AND session_user = current_user)`;

const PROVISION_SQL = `
SELECT g.allowed,
       CASE WHEN g.allowed THEN
         (SELECT pg_catalog.row_to_json(p)
            FROM identity.aps_create_institution($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) p)
       END AS row
  FROM (SELECT ${IS_AUTH_LOGIN} AS allowed) g`;

const READ_SQL = `
SELECT g.allowed,
       CASE WHEN g.allowed THEN
         (SELECT pg_catalog.json_build_object(
                   'institutionId', p.institution_id, 'slug', p.slug,
                   'displayName', p.display_name, 'aaiHomeOrg', p.aai_home_org,
                   'oidcIssuer', p.oidc_issuer, 'student', p.student, 'teacher', p.teacher,
                   'network_engineer', p.network_engineer,
                   'institution_admin', p.institution_admin)
            FROM identity.provisioned_institution($1) p)
       END AS row
  FROM (SELECT ${IS_AUTH_LOGIN} AS allowed) g`;

const NOT_AUTH = "institutionProvisioning: the database connection is not a ductus_auth login";
const OUTCOMES = new Set(["created", "existing", "slug_taken", "domain_taken", "invalid_request"]);

type SeatRow = Record<keyof InstitutionSeats, unknown>;
type ReadRow = SeatRow & {
  institutionId: unknown;
  slug: unknown;
  displayName: unknown;
  aaiHomeOrg: unknown;
  oidcIssuer: unknown;
};

const isCount = (value: unknown): value is number => Number.isSafeInteger(value);

function provisionedOf(row: ReadRow): ProvisionedInstitution {
  const { institutionId, slug, displayName, aaiHomeOrg, oidcIssuer } = row;
  const counts = [row.student, row.teacher, row.network_engineer, row.institution_admin];
  if (
    typeof institutionId !== "string" ||
    typeof slug !== "string" ||
    typeof displayName !== "string" ||
    typeof aaiHomeOrg !== "string" ||
    typeof oidcIssuer !== "string" ||
    !counts.every(isCount)
  ) {
    throw new Error("institutionProvisioning: malformed row");
  }
  return {
    institutionId,
    slug,
    displayName,
    aaiHomeOrg,
    oidcIssuer,
    seats: {
      student: row.student as number,
      teacher: row.teacher as number,
      network_engineer: row.network_engineer as number,
      institution_admin: row.institution_admin as number,
    },
  };
}

export function createInstitutionProvisioning(pool: Pick<Pool, "query">): InstitutionProvisioning {
  return {
    async provision(input) {
      try {
        const { rows } = await pool.query<{
          allowed: boolean | null;
          row: { outcome: unknown; institution_id: unknown } | null;
        }>(PROVISION_SQL, [
          input.operatorSubject,
          input.slug,
          input.displayName,
          input.aaiHomeOrg,
          input.oidcIssuer,
          input.seats.student,
          input.seats.teacher,
          input.seats.network_engineer,
          input.seats.institution_admin,
          input.requestRef,
        ]);
        const first = rows[0];
        if (first?.allowed !== true) throw new Error(NOT_AUTH);
        const { outcome, institution_id } = first.row ?? {};
        if (typeof outcome !== "string" || !OUTCOMES.has(outcome)) {
          throw new Error("institutionProvisioning: malformed row");
        }
        if (outcome === "created" || outcome === "existing") {
          if (typeof institution_id !== "string") {
            throw new Error("institutionProvisioning: malformed row");
          }
          return { outcome, institutionId: institution_id };
        }
        return { outcome: outcome as "slug_taken" | "domain_taken" | "invalid_request" };
      } catch (error) {
        // Only the code and, of ZD403, the closed cause are read, never the message.
        const { code, detail } = (error ?? {}) as { code?: unknown; detail?: unknown };
        if (code === "ZD422") return { outcome: "invalid" };
        if (code === "ZD403") {
          const cause = OPERATOR_REFUSAL_CAUSES.find((known) => known === detail) ?? null;
          return { outcome: "forbidden", cause };
        }
        throw error;
      }
    },
    async read(slug) {
      const { rows } = await pool.query<{ allowed: boolean | null; row: ReadRow | null }>(
        READ_SQL,
        [slug],
      );
      const first = rows[0];
      if (first?.allowed !== true) throw new Error(NOT_AUTH);
      return first.row === null ? null : provisionedOf(first.row);
    },
  };
}

// NF-O-USTANOVE-SRV (Ductus#2071): the operator's onboarding of an institution
// over /api/v1/ops (migration 20261223050000_institution_onboarding.sql), on
// the application's withActor: the operator comes from the session, and who
// may (an operator row in force) is the database's. ZD401, ZD403, ZD404,
// ZD409 and ZD422 become refusals; anything else, or a row outside its shape,
// is "unavailable". The institution is named by its slug, never by an id.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const SLUG = /^[a-z0-9-]{2,32}$/u;
const ONBOARDING_ACTIONS = ["created", "admin_appointed", "branding_set"] as const;

export type OnboardingAction = (typeof ONBOARDING_ACTIONS)[number];

export type OnboardingRefusal = {
  readonly status:
    "unauthenticated" | "forbidden" | "not_found" | "conflict" | "invalid" | "unavailable";
};

export type OperatorInstitutionRow = {
  readonly slug: string;
  readonly displayName: string | null;
  readonly aaiHomeOrg: string | null;
  readonly studentSeats: number;
  readonly teacherSeats: number;
  readonly networkEngineerSeats: number;
  readonly institutionAdminSeats: number;
  readonly administrators: number;
  readonly branded: boolean;
  readonly createdAt: string;
};

export type OperatorOnboardingEvent = {
  readonly eventId: string;
  readonly action: OnboardingAction;
  readonly slug: string;
  readonly operatorId: string;
  readonly requestRef: string;
  readonly userId: string | null;
  readonly at: string;
};

export type OwnOnboardingEvent = Omit<OperatorOnboardingEvent, "slug" | "operatorId">;

export type OperatorInstitutionInput = {
  readonly slug: string;
  readonly displayName: string;
  readonly aaiHomeOrg: string;
  readonly oidcIssuer: string;
  readonly seats: InstitutionSeats;
  readonly requestRef: string;
};

export type OperatorBrandingWrite = {
  readonly shortLabel: string;
  readonly universityNameHr: string | null;
  readonly universityNameEn: string | null;
  readonly sourceUrl: string | null;
  readonly permissionNote: string | null;
  readonly logo: {
    readonly mediaType: "image/png" | "image/webp";
    readonly bytes: Buffer;
    readonly width: number;
    readonly height: number;
  } | null;
};

export type InstitutionOnboarding = {
  /** The operator creates an institution; the same data again is created false. */
  create(
    token: string,
    input: OperatorInstitutionInput,
  ): Promise<
    | {
        readonly status: "ok";
        readonly slug: string;
        readonly created: boolean;
        readonly createdAt: string;
        readonly operatorId: string;
      }
    | OnboardingRefusal
  >;
  /** The operator appoints the first administrator; one already in office is appointed false. */
  appointFirstAdmin(
    token: string,
    slug: string,
    hrEduPersonUniqueId: string,
    requestRef: string,
  ): Promise<
    | {
        readonly status: "ok";
        readonly userId: string;
        readonly appointed: boolean;
        readonly appointedAt: string | null;
        readonly operatorId: string;
      }
    | OnboardingRefusal
  >;
  /** The operator replaces the mark of the institution; the time it was stored. */
  putBranding(
    token: string,
    slug: string,
    requestRef: string,
    write: OperatorBrandingWrite,
  ): Promise<
    | { readonly status: "ok"; readonly operatorId: string; readonly updatedAt: string }
    | OnboardingRefusal
  >;
  /** The operator's list: at most `limit` institutions and log entries. */
  list(
    token: string,
    limit: number,
  ): Promise<
    | {
        readonly status: "ok";
        readonly institutions: OperatorInstitutionRow[];
        readonly events: OperatorOnboardingEvent[];
        readonly truncated: boolean;
      }
    | OnboardingRefusal
  >;
  /** A confirmed administrator's read of the own institution's log. */
  mine(
    token: string,
    limit: number,
  ): Promise<
    | { readonly status: "ok"; readonly events: OwnOnboardingEvent[]; readonly truncated: boolean }
    | OnboardingRefusal
  >;
};

const ONBOARDING_REFUSALS = new Map<unknown, OnboardingRefusal["status"]>([
  ["ZD401", "unauthenticated"],
  ["ZD403", "forbidden"],
  ["ZD404", "not_found"],
  ["ZD409", "conflict"],
  ["ZD422", "invalid"],
]);

function onboardingRefusal(error: unknown): OnboardingRefusal {
  let code: unknown;
  try {
    code = error !== null && typeof error === "object" && "code" in error ? error.code : undefined;
  } catch {
    code = undefined;
  }
  return { status: ONBOARDING_REFUSALS.get(code) ?? "unavailable" };
}

const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
const isSlug = (value: unknown): value is string => typeof value === "string" && SLUG.test(value);
const isText = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const isAction = (value: unknown): value is OnboardingAction =>
  typeof value === "string" && (ONBOARDING_ACTIONS as readonly string[]).includes(value);

function instant(value: unknown): string | undefined {
  return value instanceof Date && !Number.isNaN(value.getTime()) ? value.toISOString() : undefined;
}

const ONBOARDING_SQL = {
  create: `SELECT outcome, slug, operator_id AS "operatorId", created_at AS "createdAt"
    FROM app.operator_create_institution($1::text, $2::text, $3::text, $4::text, $5::integer,
      $6::integer, $7::integer, $8::integer, $9::text)`,
  appoint: `SELECT user_id AS "userId", appointed, operator_id AS "operatorId",
      occurred_at AS "appointedAt"
    FROM app.operator_appoint_first_admin($1::text, $2::text, $3::text)`,
  branding: `SELECT operator_id AS "operatorId", updated_at AS "updatedAt"
    FROM app.operator_put_institution_branding($1::text, $2::text, $3::text, $4::text, $5::text,
      $6::bytea, $7::text, $8::integer, $9::integer, $10::text, $11::text)`,
  institutions: `SELECT slug, display_name AS "displayName", aai_home_org AS "aaiHomeOrg",
      student_seats AS "studentSeats", teacher_seats AS "teacherSeats",
      engineer_seats AS "networkEngineerSeats", admin_seats AS "institutionAdminSeats",
      administrators, branded, created_at AS "createdAt"
    FROM app.operator_institutions($1::integer)`,
  events: `SELECT event_id AS "eventId", kind AS action, slug, operator_id AS "operatorId",
      request_ref AS "requestRef", user_id AS "userId", occurred_at AS at
    FROM app.operator_institution_onboarding($1::integer)`,
  mine: `SELECT event_id AS "eventId", kind AS action, request_ref AS "requestRef",
      user_id AS "userId", occurred_at AS at
    FROM app.my_institution_onboarding($1::integer)`,
} as const;

type Rows = readonly Record<string, unknown>[];

const refused = (value: Rows | OnboardingRefusal): value is OnboardingRefusal =>
  !Array.isArray(value);

function institutionOf(row: Record<string, unknown>): OperatorInstitutionRow | undefined {
  const createdAt = instant(row.createdAt);
  const counts = [
    row.studentSeats,
    row.teacherSeats,
    row.networkEngineerSeats,
    row.institutionAdminSeats,
    row.administrators,
  ];
  if (
    !isSlug(row.slug) ||
    !(row.displayName === null || isText(row.displayName)) ||
    !(row.aaiHomeOrg === null || isText(row.aaiHomeOrg)) ||
    !counts.every((count) => Number.isSafeInteger(count) && (count as number) >= 0) ||
    typeof row.branded !== "boolean" ||
    createdAt === undefined
  ) {
    return undefined;
  }
  return {
    slug: row.slug,
    displayName: row.displayName,
    aaiHomeOrg: row.aaiHomeOrg,
    studentSeats: row.studentSeats as number,
    teacherSeats: row.teacherSeats as number,
    networkEngineerSeats: row.networkEngineerSeats as number,
    institutionAdminSeats: row.institutionAdminSeats as number,
    administrators: row.administrators as number,
    branded: row.branded,
    createdAt,
  };
}

function ownEventOf(row: Record<string, unknown>): OwnOnboardingEvent | undefined {
  const at = instant(row.at);
  if (
    !isUuid(row.eventId) ||
    !isAction(row.action) ||
    !isText(row.requestRef) ||
    // Only an appointment names an account.
    !(row.action === "admin_appointed" ? isUuid(row.userId) : row.userId === null) ||
    at === undefined
  ) {
    return undefined;
  }
  return {
    eventId: row.eventId,
    action: row.action,
    requestRef: row.requestRef,
    userId: row.userId as string | null,
    at,
  };
}

function operatorEventOf(row: Record<string, unknown>): OperatorOnboardingEvent | undefined {
  const own = ownEventOf(row);
  if (own === undefined || !isSlug(row.slug) || !isUuid(row.operatorId)) return undefined;
  return { ...own, slug: row.slug, operatorId: row.operatorId };
}

export function createInstitutionOnboarding(withActor: WithActor): InstitutionOnboarding {
  async function query(
    token: string,
    sql: string,
    values: readonly unknown[],
  ): Promise<Rows | OnboardingRefusal> {
    try {
      const { rows } = await withActor(token, (tx) =>
        tx.query<Record<string, unknown>>(sql, [...values]),
      );
      return rows;
    } catch (error) {
      return onboardingRefusal(error);
    }
  }

  const page = (limit: number) => Number.isInteger(limit) && limit >= 1 && limit <= 1000;

  return {
    async create(token, input) {
      const rows = await query(token, ONBOARDING_SQL.create, [
        input.slug,
        input.displayName,
        input.aaiHomeOrg,
        input.oidcIssuer,
        input.seats.student,
        input.seats.teacher,
        input.seats.network_engineer,
        input.seats.institution_admin,
        input.requestRef,
      ]);
      if (refused(rows)) return rows;
      const row = rows[0];
      const createdAt = instant(row?.createdAt);
      if (
        rows.length !== 1 ||
        !(row!.outcome === "created" || row!.outcome === "existing") ||
        row!.slug !== input.slug ||
        !isUuid(row!.operatorId) ||
        createdAt === undefined
      ) {
        return { status: "unavailable" };
      }
      return {
        status: "ok",
        slug: input.slug,
        created: row!.outcome === "created",
        createdAt,
        operatorId: row!.operatorId,
      };
    },

    async appointFirstAdmin(token, slug, hrEduPersonUniqueId, requestRef) {
      const rows = await query(token, ONBOARDING_SQL.appoint, [
        slug,
        hrEduPersonUniqueId,
        requestRef,
      ]);
      if (refused(rows)) return rows;
      const row = rows[0];
      if (rows.length !== 1 || row === undefined) return { status: "unavailable" };
      const appointedAt = row.appointedAt === null ? null : instant(row.appointedAt);
      if (
        !isUuid(row.userId) ||
        typeof row.appointed !== "boolean" ||
        !isUuid(row.operatorId) ||
        appointedAt === undefined ||
        // An appointment has its time; one already in office has none.
        row.appointed !== (appointedAt !== null)
      ) {
        return { status: "unavailable" };
      }
      return {
        status: "ok",
        userId: row.userId,
        appointed: row.appointed,
        appointedAt,
        operatorId: row.operatorId,
      };
    },

    async putBranding(token, slug, requestRef, write) {
      const rows = await query(token, ONBOARDING_SQL.branding, [
        slug,
        requestRef,
        write.shortLabel,
        write.universityNameHr,
        write.universityNameEn,
        write.logo?.bytes ?? null,
        write.logo?.mediaType ?? null,
        write.logo?.width ?? null,
        write.logo?.height ?? null,
        write.sourceUrl,
        write.permissionNote,
      ]);
      if (refused(rows)) return rows;
      const row = rows[0];
      const updatedAt = instant(row?.updatedAt);
      if (rows.length !== 1 || !isUuid(row?.operatorId) || updatedAt === undefined) {
        return { status: "unavailable" };
      }
      return { status: "ok", operatorId: row!.operatorId as string, updatedAt };
    },

    async list(token, limit) {
      if (!page(limit)) return { status: "invalid" };
      const institutionRows = await query(token, ONBOARDING_SQL.institutions, [limit + 1]);
      if (refused(institutionRows)) return institutionRows;
      const eventRows = await query(token, ONBOARDING_SQL.events, [limit + 1]);
      if (refused(eventRows)) return eventRows;
      const institutions: OperatorInstitutionRow[] = [];
      for (const row of institutionRows.slice(0, limit)) {
        const institution = institutionOf(row);
        if (institution === undefined) return { status: "unavailable" };
        institutions.push(institution);
      }
      const events: OperatorOnboardingEvent[] = [];
      for (const row of eventRows.slice(0, limit)) {
        const event = operatorEventOf(row);
        if (event === undefined) return { status: "unavailable" };
        events.push(event);
      }
      return {
        status: "ok",
        institutions,
        events,
        truncated: institutionRows.length > limit || eventRows.length > limit,
      };
    },

    async mine(token, limit) {
      if (!page(limit)) return { status: "invalid" };
      const rows = await query(token, ONBOARDING_SQL.mine, [limit + 1]);
      if (refused(rows)) return rows;
      const events: OwnOnboardingEvent[] = [];
      for (const row of rows.slice(0, limit)) {
        const event = ownEventOf(row);
        if (event === undefined) return { status: "unavailable" };
        events.push(event);
      }
      return { status: "ok", events, truncated: rows.length > limit };
    },
  };
}
