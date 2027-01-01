import { describe, expect, it } from "vitest";

import type { ActorTransaction, WithActor } from "../index.ts";
import { createEditingPlaces } from "./index.ts";

const savedAt = "2027-01-02T09:30:00.000Z";
const place = { block: "izmisljeni-odlomak", offset: 4 };

function portFor(rows: unknown[] | Error) {
  const calls: unknown[] = [];
  const withActor: WithActor = (token, work) =>
    work({
      async query(sql: string, values: readonly unknown[]) {
        calls.push({ token, sql, values });
        if (rows instanceof Error) throw rows;
        return { rows, rowCount: rows.length };
      },
    } as ActorTransaction);
  return { port: createEditingPlaces(withActor), calls };
}

describe("editing places", () => {
  it("reads the caller's own place with the caller's session", async () => {
    const { port, calls } = portFor([{ ...place, savedAt }]);
    expect(await port.read("session", "work")).toEqual({ status: "ok", place, savedAt });
    expect(calls).toEqual([
      { token: "session", sql: expect.stringContaining("get_editing_place($1)"), values: ["work"] },
    ]);
    expect(await portFor([]).port.read("session", "work")).toEqual({
      status: "ok",
      place: null,
      savedAt: null,
    });
  });

  it("keeps a place and forgets it", async () => {
    const kept = portFor([{ savedAt }]);
    expect(await kept.port.keep("session", "work", place)).toEqual({
      status: "ok",
      place,
      savedAt,
    });
    const gone = portFor([{ savedAt: null }]);
    expect(await gone.port.keep("session", "work", null)).toEqual({
      status: "ok",
      place: null,
      savedAt: null,
    });
    expect([...kept.calls, ...gone.calls]).toMatchObject([
      { token: "session", values: ["work", place.block, place.offset] },
      { token: "session", values: ["work", null, null] },
    ]);
  });

  it("does not take an unexpected answer of the database", async () => {
    for (const rows of [
      [{ ...place, savedAt: null }],
      [{ ...place, offset: "4", savedAt }],
      [
        { ...place, savedAt },
        { ...place, savedAt },
      ],
    ]) {
      expect(await portFor(rows).port.read("s", "w")).toEqual({ status: "unavailable" });
    }
    expect(await portFor([{ savedAt: null }]).port.keep("s", "w", place)).toEqual({
      status: "unavailable",
    });
    expect(await portFor([{ savedAt }]).port.keep("s", "w", null)).toEqual({
      status: "unavailable",
    });
  });

  it.each([
    ["ZD401", "unauthenticated"],
    ["ZD403", "not_found"],
    ["ZD422", "invalid"],
    ["57014", "unavailable"],
  ])("the database error %s is %s", async (code, status) => {
    const { port } = portFor(Object.assign(new Error("izmisljeno"), { code }));
    expect(await port.read("s", "w")).toEqual({ status });
    expect(await port.keep("s", "w", place)).toEqual({ status });
  });
});
