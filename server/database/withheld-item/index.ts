// R-152: the withheld items of a legal hold of the actor's institution. The
// RPCs check that the actor is a confirmed administrator, that the hold is of
// their institution and, for a new record, that it stands. No field carries
// text: the kind and the basis are closed lists.
import { isCalendarDate } from "../../domain/index.ts";
import type { WithActor } from "../index.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type WithheldItem = {
  itemId: string;
  itemType: string;
  basis: string;
  /** The calendar date of the item, YYYY-MM-DD. */
  itemDate: string;
  recordedBy: string;
  recordedAt: string;
};

type Refusal = {
  status: "unauthenticated" | "forbidden" | "not_found" | "conflict" | "invalid" | "unavailable";
};

export type WithheldItems = {
  list(token: string, holdId: string): Promise<{ status: "ok"; items: WithheldItem[] } | Refusal>;
  record(
    token: string,
    holdId: string,
    item: {
      itemType: string;
      basis: string;
      itemDate: string;
      /** ARH-S9b: the key of one press of the button, in lower case; absent means a new request. */
      requestKey?: string | undefined;
    },
  ): Promise<{ status: "ok"; itemId: string } | Refusal>;
};

const REFUSALS = new Map<unknown, Refusal["status"]>([
  ["ZD401", "unauthenticated"],
  ["ZD403", "forbidden"],
  ["ZD404", "not_found"],
  ["ZD409", "conflict"],
  ["ZD422", "invalid"],
]);

function refusal(error: unknown): Refusal {
  const code = error instanceof Error && "code" in error ? error.code : undefined;
  return { status: REFUSALS.get(code) ?? "unavailable" };
}

function itemOf(row: Record<string, unknown>): WithheldItem | undefined {
  const { itemId, itemType, basis, itemDate, recordedBy, recordedAt } = row;
  if (
    typeof itemId !== "string" ||
    typeof itemType !== "string" ||
    typeof basis !== "string" ||
    typeof itemDate !== "string" ||
    typeof recordedBy !== "string" ||
    !(recordedAt instanceof Date) ||
    Number.isNaN(recordedAt.getTime())
  ) {
    return undefined;
  }
  return { itemId, itemType, basis, itemDate, recordedBy, recordedAt: recordedAt.toISOString() };
}

export function createWithheldItems(withActor: WithActor): WithheldItems {
  async function ask(token: string, sql: string, params: unknown[]) {
    return (await withActor(token, (tx) => tx.query<Record<string, unknown>>(sql, params))).rows;
  }

  return {
    async list(token, holdId) {
      if (!UUID.test(holdId)) return { status: "not_found" };
      let rows: Record<string, unknown>[];
      try {
        rows = await ask(
          token,
          `SELECT item_id AS "itemId", item_type AS "itemType", basis,
                  to_char(item_date, 'YYYY-MM-DD') AS "itemDate",
                  recorded_by AS "recordedBy", recorded_at AS "recordedAt"
             FROM app.withheld_items($1::uuid)`,
          [holdId],
        );
      } catch (error) {
        return refusal(error);
      }
      const items: WithheldItem[] = [];
      for (const row of rows) {
        const item = itemOf(row);
        if (!item) return { status: "unavailable" };
        items.push(item);
      }
      return { status: "ok", items };
    },

    async record(token, holdId, { itemType, basis, itemDate, requestKey }) {
      if (!UUID.test(holdId)) return { status: "not_found" };
      // A day that does not exist never reaches the cast. It is sent as null, so
      // the database still answers first whether the caller may record at all.
      const day = isCalendarDate(itemDate) && itemDate >= "2000-01-01" ? itemDate : null;
      let rows: Record<string, unknown>[];
      try {
        rows = await ask(
          token,
          'SELECT app.record_withheld_item($1::uuid, $2, $3, $4::date, $5::uuid) AS "itemId"',
          [holdId, itemType, basis, day, requestKey ?? null],
        );
      } catch (error) {
        return refusal(error);
      }
      const itemId = rows.length === 1 ? rows[0]!.itemId : undefined;
      if (typeof itemId !== "string" || !UUID.test(itemId)) return { status: "unavailable" };
      return { status: "ok", itemId };
    },
  };
}
