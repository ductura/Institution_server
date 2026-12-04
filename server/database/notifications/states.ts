import type { WithActor } from "../index.ts";

// SRV-OBAV-ARHIVA (migration 20261221580000) and SRV-OBAV-ARHIVA-MENTOR (20261221610000): the
// archive and the snooze of the rows of a notification list, read from
// institution.notification_states in the transaction of the list itself. Internal to the
// adapters: the four lists of ./index.ts and the mentorship list of
// ../mentorship-consultations call it; server/database/index.ts does not export it. An id that is
// not the caller's own is left out by the database, so it reads as none; a snooze that has passed
// reads as null there too. A failure of the read is thrown, never read as an empty state.
export type Queryable = Parameters<Parameters<WithActor>[1]>[0];
type StateRow = { id: string; archivedAt: Date | null; snoozedUntil: Date | null };
export type NotificationState = { archivedAt: string | null; snoozedUntil: string | null };

/** At most this many ids in one read: a page of 50 and the one that tells there is more. */
export const STATE_IDS_MAX = 51;

const iso = (value: Date | null): string | null => {
  if (value === null) return null;
  if (!(value instanceof Date) || !Number.isFinite(value.getTime()))
    throw new Error("unexpected notification state");
  return value.toISOString();
};

/**
 * The rows, in their order, each with the archive and snooze of its notification id (never its
 * target); one query for up to 51 rows, none for an empty list.
 */
export async function withStates<T extends { id: string }>(
  tx: Queryable,
  rows: readonly T[],
): Promise<(T & NotificationState)[]> {
  if (rows.length === 0) return [];
  if (rows.length > STATE_IDS_MAX) throw new Error("too many notifications for one state read");
  const result = await tx.query<StateRow>(
    `SELECT id, archived_at AS "archivedAt", snoozed_until AS "snoozedUntil"
       FROM institution.notification_states($1::uuid[])`,
    [rows.map((row) => row.id)],
  );
  const states = new Map(result.rows.map((row) => [row.id, row]));
  return rows.map((row) => {
    const state = states.get(row.id);
    return {
      ...row,
      archivedAt: iso(state?.archivedAt ?? null),
      snoozedUntil: iso(state?.snoozedUntil ?? null),
    };
  });
}
