// R-203: the row of app.read_work_record_state becomes one answer, to the
// minute; any other row makes the answer unavailable. Invented values only.
import { expect, it } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import type { ActorTransaction, WithActor } from "../index.ts";

import { createWorkRecordState } from "./index.ts";

const FROM = new Date("2026-11-02T09:14:31.250Z");
const TO = new Date("2026-11-02T09:41:00.000Z");
const reading = (rows: unknown[]) => {
  const withActor: WithActor = (_token, run) =>
    run({ query: async () => ({ rows }) } as unknown as ActorTransaction);
  return createWorkRecordState(withRefs(withActor))("t", "izmisljeni-rad-0001");
};

it("gives the unconfirmed part to the minute", async () => {
  expect(await reading([{ state: "incomplete", from: FROM, to: TO }])).toEqual({
    status: "ok",
    state: "incomplete",
    affected: { from: "2026-11-02T09:14:00.000Z", to: "2026-11-02T09:41:00.000Z" },
  });
});

it.each(["not_submitted", "checking", "complete", "unreadable"])(
  "gives no time with %s",
  async (state) => {
    const expected = { status: "ok", state, affected: null };
    expect(await reading([{ state, from: null, to: null }])).toEqual(expected);
  },
);

it.each([
  ["no row", []],
  ["two rows", Array.from({ length: 2 }, () => ({ state: "complete", from: null, to: null }))],
  ["an unknown state", [{ state: "broken", from: null, to: null }]],
  ["an incomplete record without times", [{ state: "incomplete", from: null, to: null }]],
])("is unavailable for %s", async (_name, rows) => {
  expect(await reading(rows)).toEqual({ status: "unavailable" });
});
