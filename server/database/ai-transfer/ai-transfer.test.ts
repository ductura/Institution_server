// SRV-1809: the port of the transfer from an answer of the assistant maps the
// database answer and its codes, and never reads a row of an unexpected shape
// as a record. All values are invented.
import { describe, expect, it, vi } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import type { ActorTransaction, WithActor } from "../index.ts";

import { createAiTransfers } from "./index.ts";

const TOKEN = "izmisljeni-token-rada-000000000000000000001";
const ROW = {
  transferId: "00000000-0000-4000-8000-0000000000a1",
  recordSha256: "a".repeat(64),
  recordText: '{"transferSchema":"ductus-ai-transfer-v1"}',
};
const dbError = (code: string) => Object.assign(new Error(code), { code });

function portWith(query: (...args: unknown[]) => Promise<unknown>) {
  const withActor: WithActor = (token, run) =>
    run({
      query: (sql: string, params: unknown[]) => query(token, sql, params),
    } as unknown as ActorTransaction);
  return createAiTransfers(withActor);
}

describe("ai transfer port", () => {
  it("calls the function with the work, the answer and the text, and reads the row", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [ROW] });
    const out = await portWith(query).create(TOKEN, "izmisljeni-rad-0001", ROW.transferId, "Lorem");
    expect(out).toEqual({ status: "ok", ...ROW });
    expect(query).toHaveBeenCalledWith(
      TOKEN,
      expect.stringContaining("assistant.create_ai_transfer($1, $2::uuid, $3)"),
      ["izmisljeni-rad-0001", ROW.transferId, "Lorem"],
    );
  });

  it("ARH-S9b: with a request key asks the function with the key", async () => {
    const KEY = "00000000-0000-4000-8000-0000000000d1";
    const query = vi.fn().mockResolvedValue({ rows: [ROW] });
    expect(
      await portWith(query).create(TOKEN, "izmisljeni-rad-0001", ROW.transferId, "Lorem", KEY),
    ).toEqual({ status: "ok", ...ROW });
    expect(query).toHaveBeenCalledWith(
      TOKEN,
      expect.stringContaining("assistant.create_ai_transfer_with_key($1, $2::uuid, $3::uuid, $4)"),
      ["izmisljeni-rad-0001", KEY, ROW.transferId, "Lorem"],
    );
  });

  it.each([
    ["ZD401", "unauthenticated"],
    ["ZD403", "not_found"],
    ["ZD422", "invalid"],
    // ARH-S9b: a key with other content; the route declares no 409.
    ["ZD409", "invalid"],
    ["57014", "unavailable"],
  ])("%s is %s", async (code, status) => {
    const query = vi.fn(async () => {
      throw dbError(code);
    });
    expect(
      await portWith(query).create(TOKEN, "izmisljeni-rad-0001", ROW.transferId, "Lorem"),
    ).toEqual({ status });
  });

  it.each([
    ["no row", []],
    ["two rows", [ROW, ROW]],
    ["an id that is not a uuid", [{ ...ROW, transferId: "nije-uuid" }]],
    ["a hash that is not hex", [{ ...ROW, recordSha256: "Z".repeat(64) }]],
    ["an empty record", [{ ...ROW, recordText: "" }]],
    ["a record that is not text", [{ ...ROW, recordText: 1 }]],
  ])("%s is unavailable", async (_name, rows) => {
    const query = vi.fn().mockResolvedValue({ rows });
    expect(
      await portWith(query).create(TOKEN, "izmisljeni-rad-0001", ROW.transferId, "Lorem"),
    ).toEqual({ status: "unavailable" });
  });
});

describe("the transfers the record names (R-9)", () => {
  const FIRST = {
    aiTransferId: "00000000-0000-4000-8000-0000000019f1",
    transferredAt: "2026-12-31T10:05:00.000Z",
    levelKey: null,
    levelNameHr: null,
  };
  const SECOND = {
    aiTransferId: "00000000-0000-4000-8000-0000000019f2",
    transferredAt: "2026-12-31T10:20:00.000Z",
    levelKey: "uz_izjavu",
    levelNameHr: "AI uz izjavu",
  };
  const read = (query: (...args: unknown[]) => Promise<unknown>) => {
    const inner: WithActor = (token, run) =>
      run({
        query: (sql: string, params: unknown[]) => query(token, sql, params),
      } as unknown as ActorTransaction);
    return createAiTransfers(
      withRefs(inner, { "oznaka-rada-0001": "izmisljeni-rad-0001" }),
    ).recorded(TOKEN, "oznaka-rada-0001");
  };

  it("asks for the work behind the shown id; an unknown level stays null", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [FIRST, SECOND] });
    expect(await read(query)).toEqual({
      status: "ok",
      transfers: [
        {
          aiTransferId: FIRST.aiTransferId,
          transferredAt: FIRST.transferredAt,
          aiLevel: null,
        },
        {
          aiTransferId: SECOND.aiTransferId,
          transferredAt: SECOND.transferredAt,
          aiLevel: { key: "uz_izjavu", nameHr: "AI uz izjavu" },
        },
      ],
    });
    expect(query).toHaveBeenCalledWith(
      TOKEN,
      expect.stringContaining("app.read_work_ai_transfers($1)"),
      ["izmisljeni-rad-0001"],
    );
  });

  it("a record that names no transfer is an empty list", async () => {
    expect(await read(async () => ({ rows: [] }))).toEqual({ status: "ok", transfers: [] });
  });

  it.each([
    ["ZD401", "unauthenticated"],
    ["ZD403", "not_found"],
    ["ZD422", "unavailable"],
    ["57014", "unavailable"],
  ])("%s is %s", async (code, status) => {
    expect(
      await read(async () => {
        throw dbError(code);
      }),
    ).toEqual({ status });
  });

  it.each([
    ["a key without a name", { ...SECOND, levelNameHr: null }],
    ["a name without a key", { ...SECOND, levelKey: null }],
    ["an id that is not a uuid", { ...SECOND, aiTransferId: "nije-uuid" }],
    ["a time that is not text", { ...SECOND, transferredAt: null }],
  ])("%s is unavailable, never a shorter list", async (_name, row) => {
    expect(await read(async () => ({ rows: [FIRST, row] }))).toEqual({ status: "unavailable" });
  });
});
