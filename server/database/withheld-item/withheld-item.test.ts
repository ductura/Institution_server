import { expect, it } from "vitest";

import type { WithActor } from "../index.ts";
import { createWithheldItems } from "./index.ts";

const HOLD = "00000000-0000-4000-8000-0000000000c1";
const ITEM = "00000000-0000-4000-8000-0000000000f1";
const KEY = "00000000-0000-4000-8000-0000000000d1";
const ADMIN = "00000000-0000-4000-8000-0000000000a1";
const RECORDED = new Date("2026-11-21T09:15:00.000Z");
const NEW_ITEM = { itemType: "private_note", basis: "student_privacy", itemDate: "2026-11-20" };

function setup(answer: object[] | Error) {
  const calls: { sql: string; params: readonly unknown[] | undefined }[] = [];
  const withActor: WithActor = async (_token, run) =>
    run({
      async query<Row>(sql: string, params?: readonly unknown[]) {
        calls.push({ sql, params });
        if (answer instanceof Error) throw answer;
        return { rows: answer as Row[], rowCount: answer.length };
      },
    });
  return { items: createWithheldItems(withActor), calls };
}

const row = (overrides: Record<string, unknown> = {}) => ({
  itemId: ITEM,
  ...NEW_ITEM,
  recordedBy: ADMIN,
  recordedAt: RECORDED,
  ...overrides,
});

it("lists the kind, date and basis of the items, and drops any other column", async () => {
  const { items, calls } = setup([row({ note: "Izmišljeni tekst." })]);
  expect(await items.list("session", HOLD)).toEqual({
    status: "ok",
    items: [{ itemId: ITEM, ...NEW_ITEM, recordedBy: ADMIN, recordedAt: RECORDED.toISOString() }],
  });
  expect(calls.map((c) => c.params)).toEqual([[HOLD]]);
});

it.each([
  ["a date that is not text", row({ itemDate: RECORDED })],
  ["a time that is text", row({ recordedAt: "2026-11-21" })],
  ["a time that is no time", row({ recordedAt: new Date(Number.NaN) })],
  ["no basis", row({ basis: null })],
])("is unavailable when a listed row has %s", async (_name, bad) => {
  const { items } = setup([row(), bad]);
  expect(await items.list("session", HOLD)).toEqual({ status: "unavailable" });
});

it("records an item with the values as given and returns its id", async () => {
  const { items, calls } = setup([{ itemId: ITEM }]);
  expect(await items.record("session", HOLD, NEW_ITEM)).toEqual({ status: "ok", itemId: ITEM });
  expect(await items.record("session", HOLD, { ...NEW_ITEM, requestKey: KEY })).toEqual({
    status: "ok",
    itemId: ITEM,
  });
  expect(calls.map((c) => c.params)).toEqual([
    [HOLD, "private_note", "student_privacy", "2026-11-20", null],
    [HOLD, "private_note", "student_privacy", "2026-11-20", KEY],
  ]);
});

it.each(["2026-02-30", "2026-13-01", "0000-00-00", "1999-12-31", "jučer"])(
  "sends the date %s as null, so the database refuses it after the role",
  async (itemDate) => {
    const { items, calls } = setup(Object.assign(new Error("refused"), { code: "ZD422" }));
    expect(await items.record("session", HOLD, { ...NEW_ITEM, itemDate })).toEqual({
      status: "invalid",
    });
    expect(calls[0]!.params![3]).toBeNull();
  },
);

it("does not ask the database about a hold id that is not a uuid", async () => {
  const { items, calls } = setup([]);
  expect(await items.list("session", "nije-uuid")).toEqual({ status: "not_found" });
  expect(await items.record("session", "nije-uuid", NEW_ITEM)).toEqual({ status: "not_found" });
  expect(calls).toEqual([]);
});

it.each([
  ["ZD401", "unauthenticated"],
  ["ZD403", "forbidden"],
  ["ZD404", "not_found"],
  ["ZD409", "conflict"],
  ["ZD422", "invalid"],
  ["57014", "unavailable"],
])("maps %s to %s on both calls", async (code, status) => {
  const { items } = setup(Object.assign(new Error("refused"), { code }));
  expect(await items.list("session", HOLD)).toEqual({ status });
  expect(await items.record("session", HOLD, NEW_ITEM)).toEqual({ status });
});

it.each([
  ["no row", []],
  ["an id that is not a uuid", [{ itemId: "w1" }]],
])("is unavailable when recording returns %s", async (_name, rows) => {
  const { items } = setup(rows);
  expect(await items.record("session", HOLD, NEW_ITEM)).toEqual({ status: "unavailable" });
});
