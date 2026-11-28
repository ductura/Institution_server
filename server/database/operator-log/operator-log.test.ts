import { describe, expect, it, vi } from "vitest";

import { createOperatorLogReader, OPERATOR_LOG_PAGE, type OperatorLogQuery } from "./index.ts";

// DAN-843-2. The query is a fake; every value is invented, every address is
// of a documentation range (RFC 5737, RFC 3849).
const FROM = new Date("2026-11-18T00:00:00.000Z");
const TO = new Date("2026-11-18T12:00:00.000Z");
const WINDOW = { from: FROM, to: TO, after: 40 };

const row = (seq: number, change: Record<string, unknown> = {}) => ({
  seq: String(seq),
  at: new Date(FROM.getTime() + seq * 1000),
  kind: "traffic.request",
  requestId: "3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f601",
  accountKind: "anonymous",
  fields: { route: "/api/v1/ops/events", network: "198.51.100.0/24" },
  ...change,
});

function readerOver(rows: readonly unknown[]) {
  const query = vi.fn<OperatorLogQuery>(async () => ({ rows }));
  return { query, read: createOperatorLogReader(query) };
}

describe("the operator log reader", () => {
  it("calls operator_log once, with the window and after as bind parameters", async () => {
    const { query, read } = readerOver([row(41), row(42)]);
    const rows = await read(WINDOW);
    expect(query).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining(
        "FROM public.operator_log($1::timestamptz, $2::timestamptz, $3::bigint)",
      ),
      ["2026-11-18T00:00:00.000Z", "2026-11-18T12:00:00.000Z", "40"],
    );
    expect(rows.map((r) => r.seq)).toEqual([41, 42]);
    expect(rows[0]).toMatchObject({ kind: "traffic.request", accountKind: "anonymous" });
  });

  it("reads seq as text and gives it back as a number, up to 2^53-1", async () => {
    const top = Number.MAX_SAFE_INTEGER;
    const { read } = readerOver([row(41, { seq: String(top), at: new Date(FROM.getTime() + 1) })]);
    expect((await read(WINDOW))[0]?.seq).toBe(top);
  });

  it("answers an empty page", async () => {
    expect(await readerOver([]).read(WINDOW)).toEqual([]);
  });

  it("takes a full page of 1000 and refuses one row more", async () => {
    const page = Array.from({ length: OPERATOR_LOG_PAGE }, (_, at) => row(41 + at, { at: FROM }));
    expect(await readerOver(page).read(WINDOW)).toHaveLength(1000);
    await expect(readerOver([...page, row(1041, { at: FROM })]).read(WINDOW)).rejects.toThrow(
      "operator log: page too long",
    );
  });

  it.each([
    ["seq not after `after`", [row(40)]],
    ["seq out of order", [row(42), row(41)]],
    ["seq repeated", [row(41), row(41)]],
    ["seq with a leading zero", [row(41, { seq: "041" })]],
    ["seq as a number", [row(41, { seq: 41 })]],
    ["seq past 2^53-1", [row(41, { seq: "9007199254740993" })]],
    ["at before the window", [row(41, { at: new Date(FROM.getTime() - 1) })]],
    ["at at the end of the window", [row(41, { at: TO })]],
    ["at as text", [row(41, { at: "2026-11-18T09:00:00.000Z" })]],
    ["at invalid", [row(41, { at: new Date(Number.NaN) })]],
    ["fields not an object", [row(41, { fields: ["route"] })]],
    ["fields null", [row(41, { fields: null })]],
    ["a whole IPv4 address", [row(41, { fields: { client: "198.51.100.7" } })]],
    ["a whole IPv6 address", [row(41, { fields: { client: "2001:db8::7" } })]],
    ["not a row", ["41"]],
  ])("refuses the whole answer on %s", async (_name, rows) => {
    await expect(readerOver(rows).read(WINDOW)).rejects.toThrow("operator log:");
  });

  it("lets a masked network through: the function's own mask", async () => {
    const masked = row(41, { fields: { a: "198.51.100.0/24", b: "2001:db8::/48" } });
    expect((await readerOver([masked]).read(WINDOW))[0]?.fields).toEqual({
      a: "198.51.100.0/24",
      b: "2001:db8::/48",
    });
  });

  it("passes a failure of the query on as it is", async () => {
    const read = createOperatorLogReader(async () => {
      throw new Error("LOGS_READER_DATABASE_URL is not set");
    });
    await expect(read(WINDOW)).rejects.toThrow("LOGS_READER_DATABASE_URL is not set");
  });
});
