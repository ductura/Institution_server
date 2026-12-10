// SRV-STANJE: the presence of a person (docs/contracts/profile-presence-v1.md).
// The database is the guard: the owner alone, from the session, never from the
// body (identity.my_presence, identity.set_my_presence, forced RLS).
import type { WithActor } from "../database/index.ts";

export const PRESENCE_STATUSES = ["online", "busy", "away"] as const;
export type PresenceStatus = (typeof PRESENCE_STATUSES)[number];

export function isPresenceStatus(value: unknown): value is PresenceStatus {
  return typeof value === "string" && (PRESENCE_STATUSES as readonly string[]).includes(value);
}

/**
 * Whether a decoded body is exactly {status}, a state or null. Anything else
 * (a key more or less, another word, another type) is refused.
 */
export function isPresenceBody(body: unknown): body is { status: PresenceStatus | null } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return false;
  const keys = Object.keys(body);
  if (keys.length !== 1 || keys[0] !== "status") return false;
  const status = (body as { status: unknown }).status;
  return status === null || isPresenceStatus(status);
}

export type PresenceOutcome =
  | { kind: "ok"; status: PresenceStatus | null }
  | { kind: "unauthorized" | "invalid" | "unavailable" };

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const SQLSTATE = /^[0-9A-Z]{5}$/;

function codeOf(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  const code = (error as { code: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

async function call(
  token: string | undefined,
  withActor: WithActor,
  sql: string,
  params: unknown[],
): Promise<PresenceOutcome> {
  if (token === undefined || !TOKEN.test(token)) return { kind: "unauthorized" };
  let value: unknown;
  try {
    value = await withActor(
      token,
      async (tx) => (await tx.query<{ status: unknown }>(sql, params)).rows[0]?.status,
    );
  } catch (error) {
    const code = codeOf(error);
    if (code === "ZD401") return { kind: "unauthorized" };
    if (code === "ZD422") return { kind: "invalid" };
    console.error("presence failed", code !== undefined && SQLSTATE.test(code) ? code : "unknown");
    return { kind: "unavailable" };
  }
  if (value !== null && !isPresenceStatus(value)) {
    console.error("presence failed", "row_malformed");
    return { kind: "unavailable" };
  }
  return { kind: "ok", status: value };
}

/** The caller's state, null when none was set. */
export function readPresence(
  token: string | undefined,
  withActor: WithActor,
): Promise<PresenceOutcome> {
  return call(token, withActor, "SELECT identity.my_presence() AS status", []);
}

/** Sets the caller's state; null removes it. */
export function writePresence(
  token: string | undefined,
  status: PresenceStatus | null,
  withActor: WithActor,
): Promise<PresenceOutcome> {
  return call(token, withActor, "SELECT identity.set_my_presence($1::text) AS status", [status]);
}
