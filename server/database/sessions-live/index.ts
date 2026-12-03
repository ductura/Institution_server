// SRV-OP-SESIJE-UZIVO: the live sessions (migration
// 20261221390000_operator_sessions_live.sql). Scope "institution" is the
// caller's own institution, for a confirmed administrator only (ZD403
// otherwise); scope "all" is every institution, for an operator only (an
// account in identity.platform_operator, ZD403 otherwise), and the server
// also keeps that route behind step 8. Without a session ZD401, a cursor with one half
// ZD422. One withActor transaction reads the counts, the page, the time and
// the reading account;
// a row outside the expected shape makes the whole read "unavailable".
import type { WithActor } from "../index.ts";

export const LIVE_SESSION_ROLES = [
  "institution_admin",
  "network_engineer",
  "mentor",
  "teacher",
  "student",
  "none",
] as const;
export type LiveSessionRole = (typeof LIVE_SESSION_ROLES)[number];

export type LiveSessionScope = "institution" | "all";

export type LiveSessionRow = {
  readonly sessionId: string;
  readonly issuedAt: Date;
  readonly lastSeenAt: Date;
  readonly userId: string;
  readonly institutionId: string;
  readonly role: LiveSessionRole;
};

export type LiveSessionCount = {
  readonly institutionId: string;
  readonly role: LiveSessionRole;
  readonly sessions: number;
};

export type LiveSessionsCursor = { readonly issuedAt: Date; readonly sessionId: string };

export type LiveSessionsRead =
  | {
      readonly status: "ok";
      readonly asOf: Date;
      /** The account that read and its institution, for the log record. */
      readonly viewer: { readonly userId: string; readonly institutionId: string };
      readonly counts: readonly LiveSessionCount[];
      readonly sessions: readonly LiveSessionRow[];
    }
  | { readonly status: "unauthenticated" | "forbidden" | "invalid_input" | "unavailable" };

export type LiveSessionsReader = {
  read(
    token: string,
    scope: LiveSessionScope,
    after: LiveSessionsCursor | null,
  ): Promise<LiveSessionsRead>;
};

/** The most rows one page holds; the database's LIMIT. */
export const LIVE_SESSIONS_PAGE = 100;

const FUNCTIONS = {
  institution: {
    page: "app.institution_live_sessions",
    counts: "app.institution_live_session_counts",
  },
  all: { page: "app.operator_live_sessions", counts: "app.operator_live_session_counts" },
} as const satisfies Record<LiveSessionScope, { page: string; counts: string }>;

const pageSql = (fn: string) =>
  `SELECT session_id AS "sessionId", issued_at AS "issuedAt", last_seen_at AS "lastSeenAt",
          user_id AS "userId", institution_id AS "institutionId", role
     FROM ${fn}($1::timestamptz, $2::uuid)`;
const countsSql = (fn: string) =>
  `SELECT institution_id AS "institutionId", role, sessions FROM ${fn}()`;
const NOW_SQL = `SELECT pg_catalog.now() AS "asOf", a.user_id AS "userId", a.institution_id AS "institutionId"
  FROM app.current_actor() a`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

type Row = Record<string, unknown>;

const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
const isDate = (value: unknown): value is Date =>
  value instanceof Date && !Number.isNaN(value.getTime());
const isRole = (value: unknown): value is LiveSessionRole =>
  typeof value === "string" && (LIVE_SESSION_ROLES as readonly string[]).includes(value);

function sessionOf(row: Row): LiveSessionRow | undefined {
  const { sessionId, issuedAt, lastSeenAt, userId, institutionId, role } = row;
  if (
    !isUuid(sessionId) ||
    !isDate(issuedAt) ||
    !isDate(lastSeenAt) ||
    !isUuid(userId) ||
    !isUuid(institutionId) ||
    !isRole(role)
  ) {
    return undefined;
  }
  return { sessionId, issuedAt, lastSeenAt, userId, institutionId, role };
}

function countOf(row: Row): LiveSessionCount | undefined {
  const { institutionId, role, sessions } = row;
  if (
    !isUuid(institutionId) ||
    !isRole(role) ||
    typeof sessions !== "number" ||
    !Number.isSafeInteger(sessions) ||
    sessions < 1
  ) {
    return undefined;
  }
  return { institutionId, role, sessions };
}

function codeOf(error: unknown): unknown {
  try {
    return error !== null && typeof error === "object" && "code" in error ? error.code : undefined;
  } catch {
    return undefined;
  }
}

export function createLiveSessionsReader(withActor: WithActor): LiveSessionsReader {
  return {
    async read(token, scope, after) {
      const fn = FUNCTIONS[scope];
      let read: { now: readonly Row[]; counts: readonly Row[]; page: readonly Row[] };
      try {
        read = await withActor(token, async (tx) => {
          // The counts first: they raise ZD401/ZD403 before any row is read.
          const counts = (await tx.query<Row>(countsSql(fn.counts))).rows;
          const page = (
            await tx.query<Row>(pageSql(fn.page), [
              after === null ? null : after.issuedAt.toISOString(),
              after === null ? null : after.sessionId,
            ])
          ).rows;
          const now = (await tx.query<Row>(NOW_SQL)).rows;
          return { now, counts, page };
        });
      } catch (error) {
        const code = codeOf(error);
        if (code === "ZD401") return { status: "unauthenticated" };
        if (code === "ZD403") return { status: "forbidden" };
        if (code === "ZD422") return { status: "invalid_input" };
        return { status: "unavailable" };
      }
      const head = read.now[0];
      const asOf = head?.asOf;
      const userId = head?.userId;
      const institutionId = head?.institutionId;
      if (
        read.now.length !== 1 ||
        !isDate(asOf) ||
        !isUuid(userId) ||
        !isUuid(institutionId) ||
        read.page.length > LIVE_SESSIONS_PAGE
      ) {
        return { status: "unavailable" };
      }
      const sessions: LiveSessionRow[] = [];
      for (const row of read.page) {
        const session = sessionOf(row);
        if (session === undefined) return { status: "unavailable" };
        sessions.push(session);
      }
      const counts: LiveSessionCount[] = [];
      for (const row of read.counts) {
        const count = countOf(row);
        if (count === undefined) return { status: "unavailable" };
        counts.push(count);
      }
      return { status: "ok", asOf, viewer: { userId, institutionId }, counts, sessions };
    },
  };
}
