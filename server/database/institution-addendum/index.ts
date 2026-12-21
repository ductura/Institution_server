// ARH-D3 (D-301): the institution's legal addendum. Who the caller is comes
// from the main database (app.my_account, app.current_actor, over the session
// token); the addendum itself is in the legal database, whose RPCs
// (migration 20261118170000_institution_addendum.sql) trust the server for the
// institution, the actor and the decider's kind. So this module never takes an
// institution from a request: the routes pass the one the session gives. The
// open proposals (migration 20261118180000_open_addendum_proposals.sql) are of
// every institution, so their route lets in only who may decide them.
import type { WithActor } from "../index.ts";

export type AddendumLanguage = "hr" | "en";
export type AddendumDeciderKind = "app_admin" | "operator";

export type AddendumInForce = {
  version: number;
  content: string;
  contentSha256: string;
  inForceAt: string;
};

export type AddendumVersion = {
  id: string;
  language: AddendumLanguage;
  version: number;
  contentSha256: string;
  effectiveAt: string;
  proposedAt: string;
  status: "proposed" | "approved" | "rejected";
  decidedByKind: AddendumDeciderKind | null;
  decidedAt: string | null;
  inForceAt: string | null;
};

/** A proposal that waits for a decision, with its institution and its text. */
export type OpenAddendumProposal = Pick<
  AddendumVersion,
  "id" | "language" | "version" | "contentSha256" | "proposedAt" | "effectiveAt"
> & {
  institutionId: string;
  content: string;
  /** The caller's own, so someone else must decide it. */
  ownProposal: boolean;
};

type Refusal = {
  /** own_proposal: the decider is the proposal's author (migration 20261118190000). */
  status: "not_found" | "conflict" | "invalid" | "own_proposal" | "unavailable";
};

export type InstitutionAddendumStore = {
  read(institutionId: string): Promise<
    | {
        status: "ok";
        current: { hr: AddendumInForce | null; en: AddendumInForce | null };
        versions: AddendumVersion[];
      }
    | Refusal
  >;
  propose(
    institutionId: string,
    actorId: string,
    proposal: { language: AddendumLanguage; content: string; effectiveAt: string },
  ): Promise<{ status: "ok"; id: string; version: number; contentSha256: string } | Refusal>;
  /** Every institution's: only for a caller who may decide them. */
  openProposals(
    callerId: string,
  ): Promise<{ status: "ok"; proposals: OpenAddendumProposal[] } | Refusal>;
  decide(
    id: string,
    actorId: string,
    kind: AddendumDeciderKind,
    approve: boolean,
  ): Promise<
    | { status: "ok"; id: string; decision: "approved" | "rejected"; inForceAt: string | null }
    | Refusal
  >;
};

/** The legal pool's query; async, so a missing LEGAL_DATABASE_URL rejects. */
export type LegalQuery = (
  text: string,
  values: unknown[],
) => Promise<{ rows: readonly Record<string, unknown>[] }>;

export type InstitutionAdminAnswer =
  | { status: "ok"; userId: string; institutionId: string }
  | { status: "unauthenticated" | "forbidden" };

export type InstitutionAdminCheck = (token: string) => Promise<InstitutionAdminAnswer>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const BIGINT_MAX = 9223372036854775807n;

function codeOf(error: unknown): unknown {
  try {
    return error !== null && typeof error === "object" && "code" in error ? error.code : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A confirmed administrator of the caller's own institution, by
 * app.my_account() (roles in force). ZD401 or a missing actor is
 * unauthenticated; any other error is thrown, so the route answers 503.
 */
export function createInstitutionAdminCheck(withActor: WithActor): InstitutionAdminCheck {
  return async (token) => {
    let rows: readonly Record<string, unknown>[];
    try {
      ({ rows } = await withActor(token, (tx) =>
        tx.query<Record<string, unknown>>(
          `SELECT m.roles, a.user_id::text AS "userId", a.institution_id::text AS "institutionId"
             FROM app.my_account() m CROSS JOIN app.current_actor() a`,
          [],
        ),
      ));
    } catch (error) {
      if (codeOf(error) === "ZD401") return { status: "unauthenticated" };
      throw error;
    }
    if (rows.length !== 1) throw new Error("app.my_account() answered outside its class");
    const { roles, userId, institutionId } = rows[0]!;
    if (userId === null || institutionId === null) return { status: "unauthenticated" };
    if (
      !Array.isArray(roles) ||
      typeof userId !== "string" ||
      !UUID.test(userId) ||
      typeof institutionId !== "string" ||
      !UUID.test(institutionId)
    ) {
      throw new Error("app.my_account() answered outside its class");
    }
    if (!roles.includes("institution_admin")) return { status: "forbidden" };
    return { status: "ok", userId, institutionId };
  };
}

const REFUSALS = new Map<unknown, Refusal["status"]>([
  ["23505", "conflict"],
  ["23514", "invalid"],
  ["22004", "invalid"],
  ["22007", "invalid"],
  ["22008", "invalid"],
  ["P0002", "not_found"],
  // The author of a proposal may not decide it (migration 20261118190000).
  ["ZD403", "own_proposal"],
]);

function refusal(error: unknown): Refusal {
  return { status: REFUSALS.get(codeOf(error)) ?? "unavailable" };
}

function instant(value: unknown): string | undefined {
  return value instanceof Date && !Number.isNaN(value.getTime()) ? value.toISOString() : undefined;
}

function digest(value: unknown): string | undefined {
  return Buffer.isBuffer(value) && value.length === 32 ? value.toString("hex") : undefined;
}

const isVersionNumber = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 1;
const isId = (value: unknown): value is string =>
  typeof value === "string" && /^[1-9][0-9]{0,18}$/.test(value);
const isLanguage = (value: unknown): value is AddendumLanguage => value === "hr" || value === "en";
const isKind = (value: unknown): value is AddendumDeciderKind =>
  value === "app_admin" || value === "operator";

function inForceOf(rows: readonly Record<string, unknown>[]): AddendumInForce | null | undefined {
  if (rows.length === 0) return null;
  if (rows.length !== 1) return undefined;
  const row = rows[0]!;
  const contentSha256 = digest(row.content_sha256);
  const inForceAt = instant(row.in_force_at);
  if (
    !isVersionNumber(row.version) ||
    typeof row.content !== "string" ||
    contentSha256 === undefined ||
    inForceAt === undefined
  ) {
    return undefined;
  }
  return { version: row.version, content: row.content, contentSha256, inForceAt };
}

function versionOf(row: Record<string, unknown>): AddendumVersion | undefined {
  const contentSha256 = digest(row.content_sha256);
  const effectiveAt = instant(row.effective_at);
  const proposedAt = instant(row.proposed_at);
  const decidedAt = row.decided_at === null ? null : instant(row.decided_at);
  const inForceAt = row.in_force_at === null ? null : instant(row.in_force_at);
  const status = row.status;
  if (
    !isId(row.id) ||
    !isLanguage(row.language) ||
    !isVersionNumber(row.version) ||
    contentSha256 === undefined ||
    effectiveAt === undefined ||
    proposedAt === undefined ||
    decidedAt === undefined ||
    inForceAt === undefined ||
    !(status === "proposed" || status === "approved" || status === "rejected") ||
    !(row.decided_by_kind === null || isKind(row.decided_by_kind)) ||
    (status === "proposed") !== (row.decided_by_kind === null) ||
    (status === "proposed") !== (decidedAt === null) ||
    (status === "approved") !== (inForceAt !== null)
  ) {
    return undefined;
  }
  return {
    id: row.id,
    language: row.language,
    version: row.version,
    contentSha256,
    effectiveAt,
    proposedAt,
    status,
    decidedByKind: row.decided_by_kind,
    decidedAt,
    inForceAt,
  };
}

function openProposalOf(row: Record<string, unknown>): OpenAddendumProposal | undefined {
  const contentSha256 = digest(row.content_sha256);
  const proposedAt = instant(row.proposed_at);
  const effectiveAt = instant(row.effective_at);
  if (
    !isId(row.id) ||
    typeof row.institution_id !== "string" ||
    !UUID.test(row.institution_id) ||
    !isLanguage(row.language) ||
    !isVersionNumber(row.version) ||
    typeof row.content !== "string" ||
    contentSha256 === undefined ||
    proposedAt === undefined ||
    effectiveAt === undefined ||
    typeof row.own_proposal !== "boolean"
  ) {
    return undefined;
  }
  return {
    id: row.id,
    institutionId: row.institution_id,
    language: row.language,
    version: row.version,
    content: row.content,
    contentSha256,
    proposedAt,
    effectiveAt,
    ownProposal: row.own_proposal,
  };
}

export function createInstitutionAddendumStore(query: LegalQuery): InstitutionAddendumStore {
  const current = (institutionId: string, language: AddendumLanguage) =>
    query(
      `SELECT version, content, content_sha256, in_force_at
         FROM legal.current_institution_addendum($1::uuid, $2)`,
      [institutionId, language],
    );

  return {
    async read(institutionId) {
      let rows: (readonly Record<string, unknown>[])[];
      try {
        rows = (
          await Promise.all([
            current(institutionId, "hr"),
            current(institutionId, "en"),
            query(
              `SELECT id::text AS id, language, version, content_sha256, effective_at, proposed_at,
                      status, decided_by_kind, decided_at, in_force_at
                 FROM legal.institution_addendum_versions($1::uuid)`,
              [institutionId],
            ),
          ])
        ).map((result) => result.rows);
      } catch (error) {
        return refusal(error);
      }
      const hr = inForceOf(rows[0]!);
      const en = inForceOf(rows[1]!);
      if (hr === undefined || en === undefined) return { status: "unavailable" };
      const versions: AddendumVersion[] = [];
      for (const row of rows[2]!) {
        const version = versionOf(row);
        if (!version) return { status: "unavailable" };
        versions.push(version);
      }
      return { status: "ok", current: { hr, en }, versions };
    },

    async propose(institutionId, actorId, { language, content, effectiveAt }) {
      let rows: readonly Record<string, unknown>[];
      try {
        ({ rows } = await query(
          `SELECT id::text AS id, version, content_sha256
             FROM legal.propose_institution_addendum($1::uuid, $2::uuid, $3, $4, $5::timestamptz)`,
          [institutionId, actorId, language, content, effectiveAt],
        ));
      } catch (error) {
        return refusal(error);
      }
      const row = rows.length === 1 ? rows[0]! : undefined;
      const contentSha256 = digest(row?.content_sha256);
      if (!row || !isId(row.id) || !isVersionNumber(row.version) || contentSha256 === undefined) {
        return { status: "unavailable" };
      }
      return { status: "ok", id: row.id, version: row.version, contentSha256 };
    },

    async openProposals(callerId) {
      let rows: readonly Record<string, unknown>[];
      try {
        ({ rows } = await query(
          `SELECT id::text AS id, institution_id::text AS institution_id, language, version,
                  content, content_sha256, proposed_at, effective_at, own_proposal
             FROM legal.open_institution_addendum_proposals($1::uuid)`,
          [callerId],
        ));
      } catch (error) {
        return refusal(error);
      }
      const proposals: OpenAddendumProposal[] = [];
      for (const row of rows) {
        const proposal = openProposalOf(row);
        if (!proposal) return { status: "unavailable" };
        proposals.push(proposal);
      }
      return { status: "ok", proposals };
    },

    async decide(id, actorId, kind, approve) {
      if (!isId(id) || BigInt(id) > BIGINT_MAX) return { status: "not_found" };
      let rows: readonly Record<string, unknown>[];
      try {
        ({ rows } = await query(
          `SELECT status, in_force_at
             FROM legal.decide_institution_addendum($1::bigint, $2::uuid, $3, $4)`,
          [id, actorId, kind, approve],
        ));
      } catch (error) {
        return refusal(error);
      }
      const row = rows.length === 1 ? rows[0]! : undefined;
      const inForceAt = row?.in_force_at === null ? null : instant(row?.in_force_at);
      const expected = approve ? "approved" : "rejected";
      if (
        !row ||
        row.status !== expected ||
        inForceAt === undefined ||
        approve !== (inForceAt !== null)
      ) {
        return { status: "unavailable" };
      }
      return { status: "ok", id, decision: expected, inForceAt };
    },
  };
}
