// POST-SRV-OSOBNO-TEMELJ (Daniel 12. 12. 2026., settings and sounds): the
// caller's personal settings over settings.value at the personal level, no new
// table. The read is settings.read_values('personal', NULL), which returns the
// caller's own rows only (the person comes from the session, never from a
// parameter). The write is settings.set_value('personal', ...) once per key, all
// in one withActor transaction followed by the same read: a refusal of any key
// throws, withActor rolls the transaction back, and no key is changed. The
// rows become every personal key of the catalogue with the value that holds
// (personalSettingsOf), as readSettingsValues adds the catalogue's defaults.
// messages.allow_from also needs the value of the caller's institution
// (settings.read_institution_allow_from, ARH-SRV-10), and every key says whether that
// institution locked it (settings.read_institution_locks, ARH-E5: names of keys, no
// values); both are read in the same transaction.
import { type PersonalSetting, personalSettingsOf } from "../../domain/index.ts";

import type { WithActor } from "../index.ts";

/** One of the caller's own personal rows. */
export type PersonalSettingRow = {
  readonly key: string;
  readonly value: unknown;
  readonly updatedAt: string;
};

/** One write, already checked against the catalogue; value null removes the row. */
export type PersonalSettingWrite = {
  readonly key: string;
  readonly value: boolean | number | string | null;
};

export type PersonalSettingsRead =
  | { readonly status: "read"; readonly values: readonly PersonalSetting[] }
  /** No live session (ZD401). */
  | { readonly status: "unauthenticated" };

export type PersonalSettingsWrite =
  | {
      readonly status: "saved";
      readonly values: readonly PersonalSetting[];
      /** The keys whose row changed, in the order of the request. */
      readonly changed: readonly string[];
    }
  | { readonly status: "unauthenticated" }
  /** A value crosses a higher bound (ZD409); nothing was written. */
  | { readonly status: "bound_crossed" }
  /** The database refused the shape (ZD422); nothing was written. */
  | { readonly status: "invalid" };

const READ_SQL =
  "SELECT key, value, updated_at FROM settings.read_values('personal', NULL) ORDER BY key";
const INSTITUTION_SQL = 'SELECT settings.read_institution_allow_from() AS "allowFrom"';
const LOCKS_SQL = "SELECT key FROM settings.read_institution_locks() AS key";
const SET_SQL = "SELECT settings.set_value('personal', NULL, $1, $2::jsonb, NULL) AS change";

const REFUSED: ReadonlyMap<unknown, Exclude<PersonalSettingsWrite, { status: "saved" }>> = new Map([
  ["ZD401", { status: "unauthenticated" }],
  ["ZD409", { status: "bound_crossed" }],
  ["ZD422", { status: "invalid" }],
] as const);

type Row = { key: unknown; value: unknown; updated_at: unknown };
type Transaction = Parameters<Parameters<WithActor>[1]>[0];

async function readShown(tx: Transaction): Promise<readonly PersonalSetting[]> {
  const { rows } = await tx.query<Row>(READ_SQL);
  const own = rows.map(({ key, value, updated_at: updatedAt }) => {
    if (typeof key !== "string" || !(updatedAt instanceof Date))
      throw new Error("invalid personal settings row");
    return { key, value, updatedAt: updatedAt.toISOString() };
  });
  const institution = await tx.query<{ allowFrom: unknown }>(INSTITUTION_SQL);
  const allowFrom = institution.rows[0]?.allowFrom;
  if (institution.rows.length !== 1 || (allowFrom !== null && typeof allowFrom !== "string"))
    throw new Error("malformed settings.read_institution_allow_from answer");
  const locks = await tx.query<{ key: unknown }>(LOCKS_SQL);
  const locked = locks.rows.map(({ key }) => {
    if (typeof key !== "string")
      throw new Error("malformed settings.read_institution_locks answer");
    return key;
  });
  return personalSettingsOf(own, allowFrom, new Set(locked));
}

/** The database's own refusal, or undefined for any other error (thrown again by the caller). */
const refusalOf = (error: unknown) => REFUSED.get((error as { code?: unknown } | null)?.code);

export async function readPersonalSettings(
  withActor: WithActor,
  token: string,
): Promise<PersonalSettingsRead> {
  try {
    return { status: "read", values: await withActor(token, readShown) };
  } catch (error) {
    if (refusalOf(error)?.status === "unauthenticated") return { status: "unauthenticated" };
    throw error;
  }
}

export async function writePersonalSettings(
  withActor: WithActor,
  token: string,
  writes: readonly PersonalSettingWrite[],
): Promise<PersonalSettingsWrite> {
  try {
    const { values, done } = await withActor(token, async (tx) => {
      // settings.set_value takes a transaction-level advisory lock per key
      // (not per person): writing in key order means two sets naming the same
      // keys in another order wait for each other instead of deadlocking.
      const ordered = [...writes].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
      const keys = new Set<string>();
      for (const { key, value } of ordered) {
        const params = [key, value === null ? null : JSON.stringify(value)];
        const answer = await tx.query<{ change: unknown }>(SET_SQL, params);
        if (answer.rows.length !== 1) throw new Error("malformed settings.set_value answer");
        if (answer.rows[0]?.change !== null) keys.add(key);
      }
      return { values: await readShown(tx), done: keys };
    });
    // changed keeps the order of the request.
    const changed = writes.map(({ key }) => key).filter((key) => done.has(key));
    return { status: "saved", values, changed };
  } catch (error) {
    // Only the code is read; the message never leaves this folder.
    const refused = refusalOf(error);
    if (refused === undefined) throw error;
    return refused;
  }
}
