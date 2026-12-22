// The port of a work team's deadline grants (TIM-ROK-IZNIMKA-SRV; migration
// 20261224060000): the teacher of an assignment gives one work team of it an
// extension of its deadline or an exception of a late submission, with a
// reason from the closed list, and lists the grants. Every write goes through
// an RPC, never the table; the author and the institution come only from the
// session. A grant is append-only; the reason is null on a grant another
// teacher wrote.
//
// The input is checked here before the database checks it again. Refusals are
// outcomes, never thrown: ZD401 unauthorized, ZD403 not_found (one answer for
// every refusal: a foreign, empty or unknown team as an inaccessible
// assignment, C-23), ZD422 invalid_input (also a time that is not later).
// Anything else is thrown.
import type { WithActor } from "../index.ts";

const REASONS = ["justified", "technical", "agreement"] as const;
const KINDS = ["extension", "late_exception"] as const;
type Reason = (typeof REASONS)[number];
type Kind = (typeof KINDS)[number];

export type TeamDeadlineGrant = {
  readonly id: string;
  readonly teamId: string;
  readonly kind: Kind;
  /** The team's deadline an extension replaced; null on a late exception. */
  readonly previousAt: string | null;
  readonly at: string;
  /** Null on a grant another teacher wrote. */
  readonly reasonId: Reason | null;
  readonly createdBy: string;
  readonly createdAt: string;
};

export type TeamDeadlineGrantInput = {
  readonly assignmentId: string;
  readonly teamId: string;
  readonly kind: string;
  /** An instant as Date.toISOString writes it. */
  readonly at: string;
  readonly reasonId: string;
};

type Refusal = { readonly status: "unauthorized" | "not_found" };
export type TeamDeadlineGrantResult =
  | { readonly status: "granted"; readonly grant: TeamDeadlineGrant }
  | Refusal
  | { readonly status: "invalid_input" };
export type TeamDeadlineGrantList =
  { readonly status: "read"; readonly grants: TeamDeadlineGrant[] } | Refusal;

const FIELDS =
  'id, team_id AS "teamId", kind, previous_at AS "previousAt", at, reason_id AS "reasonId", ' +
  'created_by AS "createdBy", created_at AS "createdAt"';
const GRANT_SQL = `SELECT ${FIELDS}
  FROM institution.grant_team_deadline($1::uuid, $2::uuid, $3::text, $4::timestamptz, $5::text)`;
const LIST_SQL = `SELECT ${FIELDS} FROM institution.team_deadline_grants($1::uuid)`;

const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;

type Row = {
  id: unknown;
  teamId: unknown;
  kind: unknown;
  previousAt: unknown;
  at: unknown;
  reasonId: unknown;
  createdBy: unknown;
  createdAt: unknown;
};

const isId = (value: unknown): value is string =>
  typeof value === "string" && LOWER_UUID.test(value);
const isReason = (value: unknown): value is Reason =>
  (REASONS as readonly unknown[]).includes(value);
const isKind = (value: unknown): value is Kind => (KINDS as readonly unknown[]).includes(value);

/** A finite instant written by Date.toISOString, or undefined. */
function instantInput(value: unknown): string | undefined {
  if (typeof value !== "string" || !INSTANT.test(value)) return undefined;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString() === value ? value : undefined;
}

function instantOf(value: unknown): string {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
    throw new Error("invalid team deadline grant timestamp");
  }
  return value.toISOString();
}

function grantOf(row: Row): TeamDeadlineGrant {
  if (
    !isId(row.id) ||
    !isId(row.teamId) ||
    !isKind(row.kind) ||
    (row.reasonId !== null && !isReason(row.reasonId)) ||
    !isId(row.createdBy) ||
    (row.kind === "extension") !== (row.previousAt !== null)
  ) {
    throw new Error("invalid team deadline grant row");
  }
  return {
    id: row.id,
    teamId: row.teamId,
    kind: row.kind,
    previousAt: row.previousAt === null ? null : instantOf(row.previousAt),
    at: instantOf(row.at),
    reasonId: row.reasonId,
    createdBy: row.createdBy,
    createdAt: instantOf(row.createdAt),
  };
}

function codeOf(error: unknown): unknown {
  try {
    return error !== null && typeof error === "object" && "code" in error ? error.code : undefined;
  } catch {
    return undefined;
  }
}

function refusalOf(code: unknown): Refusal | undefined {
  if (code === "ZD401") return { status: "unauthorized" };
  if (code === "ZD403") return { status: "not_found" };
  return undefined;
}

export function createTeamDeadlineGrants(withActor: WithActor) {
  return {
    /** The teacher of the assignment gives one work team an extension or a late exception. */
    async grantTeamDeadline(
      token: string,
      input: TeamDeadlineGrantInput,
    ): Promise<TeamDeadlineGrantResult> {
      const at = instantInput(input.at);
      if (
        !isId(input.assignmentId) ||
        !isId(input.teamId) ||
        !isKind(input.kind) ||
        at === undefined ||
        !isReason(input.reasonId)
      ) {
        return { status: "invalid_input" };
      }
      try {
        return await withActor(token, async (tx) => {
          const { rows } = await tx.query<Row>(GRANT_SQL, [
            input.assignmentId,
            input.teamId,
            input.kind,
            at,
            input.reasonId,
          ]);
          const row = rows[0];
          // Confirmed inside the transaction, so an answer that is not this
          // grant rolls the write back.
          if (
            rows.length !== 1 ||
            row === undefined ||
            row.teamId !== input.teamId ||
            row.kind !== input.kind ||
            row.reasonId !== input.reasonId
          ) {
            throw new Error("unconfirmed team deadline grant");
          }
          const grant = grantOf(row);
          if (grant.at !== at) throw new Error("unconfirmed team deadline grant");
          return { status: "granted", grant };
        });
      } catch (error) {
        const code = codeOf(error);
        if (code === "ZD422") return { status: "invalid_input" };
        const refusal = refusalOf(code);
        if (refusal !== undefined) return refusal;
        throw error;
      }
    },
    /** The work teams' deadline grants of an assignment, oldest first, for its teacher. */
    async listTeamDeadlineGrants(
      token: string,
      assignmentId: string,
    ): Promise<TeamDeadlineGrantList> {
      if (!isId(assignmentId)) return { status: "not_found" };
      try {
        return await withActor(token, async (tx) => {
          const { rows } = await tx.query<Row>(LIST_SQL, [assignmentId]);
          return { status: "read", grants: rows.map(grantOf) };
        });
      } catch (error) {
        const refusal = refusalOf(codeOf(error));
        if (refusal !== undefined) return refusal;
        throw error;
      }
    },
  };
}

export type TeamDeadlineGrants = ReturnType<typeof createTeamDeadlineGrants>;
