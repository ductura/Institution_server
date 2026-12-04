// SRV-ME-PINS: a person's pinned places, up to five links to places inside the
// application (docs/contracts/me-pins-v1.md). The rule of a list is the same as
// the contract's (server/contracts/routes/me-pins.ts) and the database's
// (identity.is_pin_list, db/main/migrations/*_me_pins.sql); server/http/me-pins/rules.test.ts holds
// the three together. The database is the guard: the owner alone, from the
// session, never from the body.
import type { WithActor } from "../database/index.ts";

export const PINS_MAX = 5;
export const PIN_HREF_MAX = 256;
export const PIN_LABEL_MAX = 60;
export const PIN_HREF_SOURCE = "^/([A-Za-z0-9._~!$&'()*+,;=:@/?#-]|%[0-9A-Fa-f]{2})*$";

const HREF = new RegExp(PIN_HREF_SOURCE);
// Control (C0, DEL, C1), line and paragraph separators, and every bidirectional
// control (Bidi_Control: U+061C, U+200E, U+200F, U+202A-U+202E, U+2066-U+2069;
// the migration lists the same twelve). Arabic and Hebrew letters stay allowed.
// A lone surrogate (\p{Cs} in a u regex) too: PostgreSQL cannot store it, so it
// is refused here with 422 rather than failing in the database.
const LABEL_REFUSED = /[\u0000-\u001F\u007F-\u009F\u2028\u2029\p{Bidi_Control}\p{Cs}]/u;
// At least one character that is not white space. The migration's list is
// the same text (server/http/me-pins/rules.test.ts holds the two together).
export const LABEL_VISIBLE =
  /[^\u0009-\u000D \u0085\u00A0\u1680\u2000-\u200D\u2028\u2029\u202F\u205F\u2060\u3000\uFEFF]/u;

export type Pin = { href: string; label: string };

/** The 422 code a list is refused with. */
export type PinsRefusal =
  "invalid_input" | "too_many_pins" | "invalid_pin_href" | "invalid_pin_label";

export function isPinHref(value: string): boolean {
  return (
    value.length >= 1 && value.length <= PIN_HREF_MAX && HREF.test(value) && !value.includes("//")
  );
}

export function isPinLabel(value: string): boolean {
  const length = [...value].length;
  return (
    length >= 1 &&
    length <= PIN_LABEL_MAX &&
    !LABEL_REFUSED.test(value) &&
    LABEL_VISIBLE.test(value)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Why a decoded body {pins} is not a list of pinned places, or null when it is
 * one. A wrong shape (a key missing or added, a value of the wrong type) is
 * invalid_input; more than five places too_many_pins; then the first place
 * whose href or label is refused names that field.
 */
export function pinsRefusal(body: unknown): PinsRefusal | null {
  if (!isRecord(body) || Object.keys(body).length !== 1 || !Array.isArray(body.pins)) {
    return "invalid_input";
  }
  const pins: unknown[] = body.pins;
  for (const pin of pins) {
    if (
      !isRecord(pin) ||
      Object.keys(pin).length !== 2 ||
      typeof pin.href !== "string" ||
      typeof pin.label !== "string"
    ) {
      return "invalid_input";
    }
  }
  if (pins.length > PINS_MAX) return "too_many_pins";
  for (const pin of pins as Pin[]) {
    if (!isPinHref(pin.href)) return "invalid_pin_href";
    if (!isPinLabel(pin.label)) return "invalid_pin_label";
  }
  return null;
}

export type PinsOutcome =
  { kind: "ok"; pins: Pin[] } | { kind: "unauthorized" | "invalid" | "unavailable" };

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const SQLSTATE = /^[0-9A-Z]{5}$/;

function codeOf(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  const code = (error as { code: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

function listOf(value: unknown): Pin[] | null {
  if (!Array.isArray(value)) return null;
  const pins = value as unknown[];
  return pins.every((p) => isRecord(p) && typeof p.href === "string" && typeof p.label === "string")
    ? (pins as Pin[]).map((p) => ({ href: p.href, label: p.label }))
    : null;
}

async function call(
  token: string | undefined,
  withActor: WithActor,
  sql: string,
  params: unknown[],
): Promise<PinsOutcome> {
  if (token === undefined || !TOKEN.test(token)) return { kind: "unauthorized" };
  let value: unknown;
  try {
    value = await withActor(
      token,
      async (tx) => (await tx.query<{ pins: unknown }>(sql, params)).rows[0]?.pins,
    );
  } catch (error) {
    const code = codeOf(error);
    if (code === "ZD401") return { kind: "unauthorized" };
    if (code === "ZD422") return { kind: "invalid" };
    console.error("pins failed", code !== undefined && SQLSTATE.test(code) ? code : "unknown");
    return { kind: "unavailable" };
  }
  const pins = listOf(value);
  if (pins === null) {
    console.error("pins failed", "row_malformed");
    return { kind: "unavailable" };
  }
  return { kind: "ok", pins };
}

/** The caller's pinned places, in their order ([] when there are none). */
export function readPins(token: string | undefined, withActor: WithActor): Promise<PinsOutcome> {
  return call(token, withActor, "SELECT identity.my_pins() AS pins", []);
}

/** Replaces the caller's pinned places; [] removes them all. */
export function writePins(
  token: string | undefined,
  pins: readonly Pin[],
  withActor: WithActor,
): Promise<PinsOutcome> {
  return call(token, withActor, "SELECT identity.set_my_pins($1::jsonb) AS pins", [
    JSON.stringify(pins),
  ]);
}
