import { createHash } from "node:crypto";

import type { Pool } from "pg";

import type { WithActor } from "./with-actor.ts";

// IDE-2FA-SRV: TOTP as a second factor of teachers and administrators, never
// a way to sign in (D-09). Every write goes over the ductus_auth login, as the
// WebAuthn confirmation does; the status read goes over the app login.

/** A refusal of identity.* (SQLSTATE of migration 20261224510000). */
export type TotpRefusal = "unauthenticated" | "forbidden" | "locked" | "invalid" | "replayed";
/** The port's calls; each names its closed reason when the database answers out of shape. */
type TotpCall = keyof typeof TOTP_SQL;
/** Closed: the HTTP layer logs it as one stderr reason (TotpFault). */
export type TotpUnavailableReason = `${TotpCall}_malformed` | "status_malformed";
type Unavailable = { readonly status: "unavailable"; readonly reason: TotpUnavailableReason };
type Result<T> = T | { readonly status: TotpRefusal } | Unavailable;

/** AES-256-GCM sealed secret, as session/sealTotpSecret makes it (database does not import session). */
export type SealedSecret = { readonly ciphertext: Buffer; readonly nonce: Buffer };

export type TotpSecretRow = {
  readonly credentialId: string;
  readonly sealed: SealedSecret;
  /** The last accepted step; null before the first. */
  readonly lastStep: number | null;
};

export type TotpAuth = {
  begin(
    token: string,
    credentialId: string,
    sealed: SealedSecret,
  ): Promise<Result<{ readonly status: "begun" }>>;
  secret(
    token: string,
    pending: boolean,
  ): Promise<Result<{ readonly status: "read"; readonly row: TotpSecretRow }>>;
  /** `hashes` only for a pending credential (ten recovery hashes), null for an active one. */
  confirm(
    token: string,
    credentialId: string,
    step: number,
    hashes: readonly Buffer[] | null,
  ): Promise<Result<{ readonly status: "enrolled" } | { readonly status: "verified" }>>;
  /** Only after a code read with `secret` did not match; never while locked. */
  fail(
    token: string,
    credentialId: string,
  ): Promise<Result<{ readonly status: "counted"; readonly locked: boolean }>>;
  recover(
    token: string,
    codeHash: Buffer,
  ): Promise<Result<{ readonly status: "confirmed" | "refused" | "locked" }>>;
  replaceCodes(
    token: string,
    hashes: readonly Buffer[],
  ): Promise<Result<{ readonly status: "replaced" }>>;
};

export type SecondFactorStatus = {
  /** Either of the two below: the account must hold a factor. */
  readonly required: boolean;
  /** A confirmed administrator or an operator (IDE-2FA-SRV-PROVEDBA). */
  readonly adminRequired: boolean;
  /**
   * A teacher (role in force) of an institution that requires the factor of
   * its teachers (IDE-2FA-SRV-NASTAVNIK, 20261225540000); never published.
   */
  readonly teacherRequired: boolean;
  readonly totp: "active" | "pending" | "none";
  readonly webauthn: boolean;
  readonly confirmed: boolean;
  readonly recoveryCodesLeft: number;
  readonly locked: boolean;
};
export type SecondFactorStatusReader = (
  token: string,
) => Promise<
  | { readonly status: "read"; readonly value: SecondFactorStatus }
  | { readonly status: "unauthenticated" }
  | Unavailable
>;

/** The call runs only on a pure ductus_auth login (as CONFIRM_SQL of operator-session.ts). */
const guarded = (call: string) => `
SELECT CASE WHEN (SELECT NOT r.rolsuper AND NOT r.rolbypassrls
                         AND pg_catalog.pg_has_role(r.oid, 'ductus_auth', 'USAGE')
                         AND NOT pg_catalog.pg_has_role(r.oid, 'ductus_app', 'MEMBER')
                    FROM pg_catalog.pg_roles r
                   WHERE r.rolname=session_user AND session_user=current_user)
            THEN ${call}
       END AS result`;

export const TOTP_SQL = Object.freeze({
  begin: guarded("identity.begin_totp_enrolment($1::bytea,$2::uuid,$3::bytea,$4::bytea)"),
  // A set-returning function cannot stand in CASE: one row as jsonb, bytes in hex.
  secret: guarded(`(SELECT pg_catalog.jsonb_build_object(
                'credential', t.credential, 'ciphertext', pg_catalog.encode(t.ciphertext, 'hex'),
                'nonce', pg_catalog.encode(t.nonce, 'hex'), 'lastStep', t.last_step)
              FROM identity.totp_secret_for_session($1::bytea,$2::boolean) t)`),
  confirm: guarded("identity.confirm_totp_session($1::bytea,$2::uuid,$3::bigint,$4::bytea[])"),
  fail: guarded("identity.record_totp_failure($1::bytea,$2::uuid)"),
  recover: guarded("identity.use_totp_recovery_code($1::bytea,$2::bytea)"),
  replaceCodes: guarded("identity.replace_totp_recovery_codes($1::bytea,$2::bytea[])"),
});

const REFUSED: ReadonlyMap<string, TotpRefusal> = new Map([
  ["ZD401", "unauthenticated"],
  ["ZD403", "forbidden"],
  ["ZD409", "replayed"],
  ["ZD422", "invalid"],
  ["ZD429", "locked"],
] as const);

const TOKEN = /^[A-Za-z0-9_-]{43}$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const HEX = /^(?:[0-9a-f]{2})+$/u;

/** One guarded call; the answer goes through `read`, a refusal keeps its meaning. */
async function call<T>(
  pool: Pick<Pool, "query">,
  sql: string,
  token: string,
  rest: readonly unknown[],
  read: (value: unknown) => T | undefined,
  name: TotpCall,
): Promise<Result<T>> {
  if (!TOKEN.test(token)) return { status: "unauthenticated" };
  try {
    const { rows } = await pool.query<{ result: unknown }>(sql, [
      createHash("sha256").update(token).digest(),
      ...rest,
    ]);
    const value = rows.length === 1 ? read(rows[0]?.result) : undefined;
    return value ?? { status: "unavailable", reason: `${name}_malformed` };
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    const status = typeof code === "string" ? REFUSED.get(code) : undefined;
    if (status !== undefined) return { status };
    throw error;
  }
}

function secretRow(value: unknown): { status: "read"; row: TotpSecretRow } | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { credential, ciphertext, nonce, lastStep } = value as Record<string, unknown>;
  if (typeof credential !== "string" || !UUID.test(credential)) return undefined;
  if (typeof ciphertext !== "string" || !HEX.test(ciphertext)) return undefined;
  if (typeof nonce !== "string" || !HEX.test(nonce)) return undefined;
  if (lastStep !== null && !(Number.isSafeInteger(lastStep) && (lastStep as number) >= 0))
    return undefined;
  return {
    status: "read",
    row: {
      credentialId: credential,
      sealed: { ciphertext: Buffer.from(ciphertext, "hex"), nonce: Buffer.from(nonce, "hex") },
      lastStep: lastStep as number | null,
    },
  };
}

const literal =
  <const S extends string>(...allowed: readonly S[]) =>
  (value: unknown): { status: S } | undefined =>
    allowed.includes(value as S) ? { status: value as S } : undefined;

export function createTotpAuth(pool: Pick<Pool, "query">): TotpAuth {
  return {
    begin: (token, credentialId, sealed) =>
      call(
        pool,
        TOTP_SQL.begin,
        token,
        [credentialId, sealed.ciphertext, sealed.nonce],
        (v) => (v === true ? { status: "begun" as const } : undefined),
        "begin",
      ),
    secret: (token, pending) => call(pool, TOTP_SQL.secret, token, [pending], secretRow, "secret"),
    confirm: (token, credentialId, step, hashes) =>
      call(
        pool,
        TOTP_SQL.confirm,
        token,
        [credentialId, String(step), hashes],
        literal("enrolled", "verified"),
        "confirm",
      ),
    fail: (token, credentialId) =>
      call(
        pool,
        TOTP_SQL.fail,
        token,
        [credentialId],
        (v) => (typeof v === "boolean" ? { status: "counted" as const, locked: v } : undefined),
        "fail",
      ),
    recover: (token, codeHash) =>
      call(
        pool,
        TOTP_SQL.recover,
        token,
        [codeHash],
        literal("confirmed", "refused", "locked"),
        "recover",
      ),
    replaceCodes: (token, hashes) =>
      call(
        pool,
        TOTP_SQL.replaceCodes,
        token,
        [hashes],
        (v) => (v === true ? { status: "replaced" as const } : undefined),
        "replaceCodes",
      ),
  };
}

function statusOf(value: unknown): SecondFactorStatus | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const v = value as Record<string, unknown>;
  const left = v.recovery_codes_left;
  if (
    typeof v.required !== "boolean" ||
    typeof v.admin_required !== "boolean" ||
    typeof v.teacher_required !== "boolean" ||
    v.required !== (v.admin_required || v.teacher_required) ||
    (v.totp !== "active" && v.totp !== "pending" && v.totp !== "none") ||
    typeof v.webauthn !== "boolean" ||
    typeof v.confirmed !== "boolean" ||
    typeof left !== "number" ||
    !Number.isSafeInteger(left) ||
    left < 0 ||
    typeof v.locked !== "boolean"
  )
    return undefined;
  return {
    required: v.required,
    adminRequired: v.admin_required,
    teacherRequired: v.teacher_required,
    totp: v.totp,
    webauthn: v.webauthn,
    confirmed: v.confirmed,
    recoveryCodesLeft: left,
    locked: v.locked,
  };
}

/** app.my_second_factor() in one withActor transaction. */
export function createSecondFactorStatusReader(withActor: WithActor): SecondFactorStatusReader {
  return async (token) => {
    try {
      return await withActor(token, async (tx) => {
        const { rows } = await tx.query<{ status: unknown }>(
          "SELECT app.my_second_factor() AS status",
        );
        const value = rows.length === 1 ? statusOf(rows[0]?.status) : undefined;
        return value === undefined
          ? { status: "unavailable" as const, reason: "status_malformed" }
          : { status: "read" as const, value };
      });
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === "ZD401")
        return { status: "unauthenticated" };
      throw error;
    }
  };
}

/** Why a sensitive action waits for the second factor; null when it may go on. */
export type FreshSecondFactorRefusal =
  "second_factor_required" | "second_factor_enrolment_required";
export type FreshSecondFactorReader = (
  token: string,
) => Promise<
  | { readonly status: "read"; readonly refusal: FreshSecondFactorRefusal | null }
  | { readonly status: "unauthenticated" }
  | Unavailable
>;

const FRESH_REFUSALS: ReadonlySet<unknown> = new Set<FreshSecondFactorRefusal | null>([
  null,
  "second_factor_required",
  "second_factor_enrolment_required",
]);

/**
 * OC-85: whether this session confirmed the second factor in the last 15 minutes
 * (app.fresh_second_factor_refusal). A person with no factor is not asked, unless
 * their institution requires it of its teachers.
 */
export function createFreshSecondFactorReader(withActor: WithActor): FreshSecondFactorReader {
  return async (token) => {
    try {
      return await withActor(token, async (tx) => {
        const { rows } = await tx.query<{ refusal: unknown }>(
          "SELECT app.fresh_second_factor_refusal() AS refusal",
        );
        const value = rows.length === 1 ? rows[0]?.refusal : undefined;
        return FRESH_REFUSALS.has(value)
          ? { status: "read" as const, refusal: value as FreshSecondFactorRefusal | null }
          : { status: "unavailable" as const, reason: "status_malformed" };
      });
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === "ZD401")
        return { status: "unauthenticated" };
      throw error;
    }
  };
}
