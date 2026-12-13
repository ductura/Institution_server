// POST-SRV-MOJE-SESIJE: the own sessions of the signed-in person (migration
// 20261223320000_profile_sessions.sql). Each call is one withActor
// transaction over the caller's session key; the database decides whose
// sessions they are (only the caller's own account), so no id of a person or
// institution goes in. A row outside the expected shape makes the whole
// answer "unavailable". ZD401 is unauthenticated, ZD404 not found (another's
// session is the same as none), ZD409 the calling session.
import type { WithActor } from "../index.ts";

export const OWN_SESSION_BROWSERS = [
  "chrome",
  "edge",
  "firefox",
  "safari",
  "opera",
  "other",
] as const;
export const OWN_SESSION_PLATFORMS = [
  "windows",
  "macos",
  "linux",
  "android",
  "ios",
  "chromeos",
  "other",
] as const;
export type OwnSessionBrowser = (typeof OWN_SESSION_BROWSERS)[number];
export type OwnSessionPlatform = (typeof OWN_SESSION_PLATFORMS)[number];

/** The most rows the database answers; its LIMIT. */
export const OWN_SESSIONS_LIMIT = 100;

export type OwnSessionDevice = {
  readonly browser: OwnSessionBrowser;
  readonly platform: OwnSessionPlatform;
};

export type OwnSessionRow = {
  readonly sessionId: string;
  readonly issuedAt: Date;
  readonly lastSeenAt: Date;
  /** Null while no device was noted for the session. */
  readonly device: OwnSessionDevice | null;
  readonly current: boolean;
};

/** The roles of the action record a person closes a session in. */
export type OwnSessionActorRole = "institution_admin" | "network_engineer" | "teacher" | "student";

/** Who acts, for the action record: the account, its calling session and its role (null for none). */
export type OwnSessionActor = {
  readonly userId: string;
  readonly sessionId: string;
  readonly role: OwnSessionActorRole | null;
};

type Failure = { readonly status: "unauthenticated" | "unavailable" };

export type OwnSessionsRead =
  { readonly status: "ok"; readonly sessions: readonly OwnSessionRow[] } | Failure;

export type OwnSessionClose =
  | { readonly status: "closed"; readonly actor: OwnSessionActor }
  | { readonly status: "not_found" | "current" }
  | Failure;

export type OwnSessionsCloseOthers =
  | {
      readonly status: "closed";
      readonly actor: OwnSessionActor;
      readonly closed: readonly string[];
    }
  | Failure;

export type OwnSessionsPort = {
  /** Notes `device` for the calling session (the first note stays), then reads. */
  read(token: string, device: OwnSessionDevice | null): Promise<OwnSessionsRead>;
  close(token: string, sessionId: string): Promise<OwnSessionClose>;
  closeOthers(token: string): Promise<OwnSessionsCloseOthers>;
};

const NOTE_SQL = "SELECT app.note_my_session_device($1::text, $2::text) AS noted";
const READ_SQL = `SELECT session_id AS "sessionId", issued_at AS "issuedAt", last_seen_at AS "lastSeenAt",
       browser, platform, is_current AS "current"
  FROM app.my_sessions()`;
const ACTOR_SQL = `SELECT user_id AS "userId", session_id AS "sessionId", role FROM app.my_session_actor()`;
const CLOSE_SQL = "SELECT app.close_my_session($1::uuid)";
const CLOSE_OTHERS_SQL = `SELECT session_id AS "sessionId" FROM app.close_my_other_sessions()`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const ROLES: readonly string[] = ["institution_admin", "network_engineer", "teacher", "student"];

type Row = Record<string, unknown>;

const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
const isDate = (value: unknown): value is Date =>
  value instanceof Date && !Number.isNaN(value.getTime());
const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T =>
  typeof value === "string" && (list as readonly string[]).includes(value);

function codeOf(error: unknown): unknown {
  try {
    return error !== null && typeof error === "object" && "code" in error ? error.code : undefined;
  } catch {
    return undefined;
  }
}

function sessionOf(row: Row): OwnSessionRow | undefined {
  const { sessionId, issuedAt, lastSeenAt, browser, platform, current } = row;
  if (
    !isUuid(sessionId) ||
    !isDate(issuedAt) ||
    !isDate(lastSeenAt) ||
    typeof current !== "boolean"
  ) {
    return undefined;
  }
  let device: OwnSessionDevice | null = null;
  if (browser !== null || platform !== null) {
    if (!oneOf(OWN_SESSION_BROWSERS, browser) || !oneOf(OWN_SESSION_PLATFORMS, platform)) {
      return undefined;
    }
    device = { browser, platform };
  }
  return { sessionId, issuedAt, lastSeenAt, device, current };
}

function actorOf(rows: readonly Row[]): OwnSessionActor | undefined {
  const row = rows[0];
  if (rows.length !== 1 || row === undefined) return undefined;
  const { userId, sessionId, role } = row;
  if (!isUuid(userId) || !isUuid(sessionId)) return undefined;
  if (role !== null && !ROLES.includes(role as string)) return undefined;
  return { userId, sessionId, role: role as OwnSessionActorRole | null };
}

/**
 * SRV-SESIJE-UREDAJ-PRIJAVA: notes `device` for the session behind `token`
 * (the first note stays) and answers whether this call wrote it. The login
 * calls it right after openSession, so every session carries its device from
 * the start, not only once it opens its own list. An error is the caller's.
 */
export type SessionDeviceNote = (token: string, device: OwnSessionDevice) => Promise<boolean>;

/** The note over one withActor; server/http/auth.ts gives it to the login. */
export function createSessionDeviceNote(withActor: WithActor): SessionDeviceNote {
  return (token, device) =>
    withActor(token, async (tx) => {
      const { rows } = await tx.query<{ noted: unknown }>(NOTE_SQL, [
        device.browser,
        device.platform,
      ]);
      return rows[0]?.noted === true;
    });
}

/** The port over one withActor; server/http/profile-sessions receives it. */
export function createOwnSessionsPort(withActor: WithActor): OwnSessionsPort {
  return {
    async read(token, device) {
      let rows: readonly Row[];
      try {
        rows = await withActor(token, async (tx) => {
          if (device !== null) await tx.query(NOTE_SQL, [device.browser, device.platform]);
          return (await tx.query<Row>(READ_SQL)).rows;
        });
      } catch (error) {
        return codeOf(error) === "ZD401"
          ? { status: "unauthenticated" }
          : { status: "unavailable" };
      }
      if (rows.length > OWN_SESSIONS_LIMIT) return { status: "unavailable" };
      const sessions: OwnSessionRow[] = [];
      for (const row of rows) {
        const session = sessionOf(row);
        if (session === undefined) return { status: "unavailable" };
        sessions.push(session);
      }
      // Exactly one is the calling session: the database puts it first.
      if (sessions.filter((session) => session.current).length !== 1 || !sessions[0]?.current) {
        return { status: "unavailable" };
      }
      return { status: "ok", sessions };
    },

    async close(token, sessionId) {
      let actor: OwnSessionActor;
      try {
        actor = await withActor(token, async (tx) => {
          // The actor first, while the calling session is surely live; a
          // malformed actor rolls the close back.
          const found = actorOf((await tx.query<Row>(ACTOR_SQL)).rows);
          if (found === undefined) throw new Error("actor outside the expected shape");
          await tx.query(CLOSE_SQL, [sessionId]);
          return found;
        });
      } catch (error) {
        const code = codeOf(error);
        if (code === "ZD401") return { status: "unauthenticated" };
        if (code === "ZD404") return { status: "not_found" };
        if (code === "ZD409") return { status: "current" };
        return { status: "unavailable" };
      }
      return { status: "closed", actor };
    },

    async closeOthers(token) {
      try {
        return await withActor(token, async (tx) => {
          const actor = actorOf((await tx.query<Row>(ACTOR_SQL)).rows);
          if (actor === undefined) throw new Error("actor outside the expected shape");
          const closed = (await tx.query<Row>(CLOSE_OTHERS_SQL)).rows.map((row) => row.sessionId);
          if (!closed.every(isUuid)) throw new Error("closed id outside the expected shape");
          return { status: "closed" as const, actor, closed };
        });
      } catch (error) {
        return codeOf(error) === "ZD401"
          ? { status: "unauthenticated" }
          : { status: "unavailable" };
      }
    },
  };
}
