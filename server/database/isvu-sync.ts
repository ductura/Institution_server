// The caller's own ISVU sync for GET /api/v1/me/isvu-sync (SRV-DS-ISVU-SINK,
// Ductus#2063): one withActor transaction, one statement over
// app.my_isvu_sync(), which takes no argument and answers exactly one row for
// the session's person. syncedAt is the confirmed_at of the latest counted
// ISVU import (null without one); unrecognized is whether ISVU recognised the
// person in no course. ZD401 (no live session) is `unauthenticated`; any other
// error, and a result that is not one such row, is thrown on and the route
// answers it as 503.
import type { WithActor } from "./with-actor.ts";

export type MyIsvuSync = {
  /** Date.toISOString of the latest counted confirmation, or null. */
  readonly syncedAt: string | null;
  readonly unrecognized: boolean;
};

export type MyIsvuSyncResult =
  | { readonly ok: true; readonly value: MyIsvuSync }
  | { readonly ok: false; readonly reason: "unauthenticated" };

export type MyIsvuSyncReader = (token: string) => Promise<MyIsvuSyncResult>;

const READ_SQL = `SELECT s.synced_at AS "syncedAt", s.unrecognized FROM app.my_isvu_sync() s`;

type Row = { syncedAt: unknown; unrecognized: unknown };

/** The answer for the rows of app.my_isvu_sync(); throws on any other shape. */
export function myIsvuSyncOf(rows: readonly Row[]): MyIsvuSync {
  const row = rows.length === 1 ? rows[0] : undefined;
  const at = row?.syncedAt;
  if (
    row === undefined ||
    typeof row.unrecognized !== "boolean" ||
    (at !== null && !(at instanceof Date && Number.isFinite(at.getTime())))
  ) {
    throw new Error("myIsvuSync: malformed row");
  }
  return { syncedAt: at === null ? null : at.toISOString(), unrecognized: row.unrecognized };
}

export function createMyIsvuSyncReader(withActor: WithActor): MyIsvuSyncReader {
  return async (token) => {
    try {
      const rows = await withActor(token, async (tx) => (await tx.query<Row>(READ_SQL)).rows);
      return { ok: true, value: myIsvuSyncOf(rows) };
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === "ZD401") {
        return { ok: false, reason: "unauthenticated" };
      }
      throw error;
    }
  };
}
