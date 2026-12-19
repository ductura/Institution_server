// LM-POPRAVI-SRV: the port of Lekta's repair in the editor, over a fake transaction. Who may is
// the database's (418-lekta-editor-repair.sql); here: what reaches it and how its answers map.
// Invented values only.
import { describe, expect, it, vi } from "vitest";

import type { WithActor } from "../index.ts";

import { createLektaEditorRepair, repairFacultyOf, repairStateOf } from "./lekta-editor-repair.ts";

const TOKEN = "T".repeat(43);
const ROW = {
  slug: "demo-fakultet",
  displayName: "Demo fakultet (test)",
  enabled: true,
  changedAt: "2026-12-19T10:00:00.000Z",
};
const failure = (code: string) => Object.assign(new Error(code), { code });

function fake(answer: object[] | Error) {
  const query = vi.fn(async (sql: string, values?: readonly unknown[]) => {
    void sql;
    void values;
    if (answer instanceof Error) throw answer;
    return { rows: answer, rowCount: answer.length };
  });
  const withActor = vi.fn((token: string, run: Parameters<WithActor>[1]) => {
    expect(token).toBe(TOKEN);
    return run({ query } as never);
  }) as unknown as WithActor;
  return { query, repair: createLektaEditorRepair(withActor) };
}

describe("repairFacultyOf", () => {
  it("takes a row of the function's shape, a faculty never switched with no time", () => {
    expect(repairFacultyOf(ROW)).toEqual(ROW);
    expect(repairFacultyOf({ ...ROW, enabled: false, changedAt: null }).changedAt).toBeNull();
  });

  it.each([
    ["no row", undefined],
    ["a slug with capitals", { ...ROW, slug: "Demo" }],
    ["an empty name", { ...ROW, displayName: "" }],
    ["a switch as text", { ...ROW, enabled: "true" }],
    ["a time as a date", { ...ROW, changedAt: new Date("2026-12-19") }],
    ["a time without milliseconds", { ...ROW, changedAt: "2026-12-19T10:00:00Z" }],
  ])("refuses %s", (_name, row) => {
    expect(() => repairFacultyOf(row as never)).toThrow("malformed row");
  });
});

describe("repairStateOf", () => {
  it("takes exactly one row", () => {
    expect(repairStateOf([{ enabled: false, changedAt: null }])).toEqual({
      enabled: false,
      changedAt: null,
    });
    expect(() => repairStateOf([])).toThrow("malformed row");
    expect(() => repairStateOf([ROW, ROW])).toThrow("malformed row");
    expect(() => repairStateOf([{ enabled: null, changedAt: null }])).toThrow("malformed row");
  });
});

describe("list", () => {
  it("reads every faculty through the function", async () => {
    const { query, repair } = fake([ROW]);
    await expect(repair.list(TOKEN)).resolves.toEqual({ status: "listed", faculties: [ROW] });
    expect(query.mock.calls[0]?.[0]).toContain("institution.lekta_editor_repairs()");
  });

  it.each([
    ["ZD401", "unauthorized"],
    ["ZD403", "forbidden"],
  ])("maps %s to %s", async (code, status) => {
    await expect(fake(failure(code)).repair.list(TOKEN)).resolves.toEqual({ status });
  });

  it("throws anything else and a malformed row", async () => {
    await expect(fake(failure("ZD422")).repair.list(TOKEN)).rejects.toThrow("ZD422");
    await expect(fake([{ ...ROW, slug: "" }]).repair.list(TOKEN)).rejects.toThrow("malformed");
  });
});

describe("set", () => {
  it("passes the slug and the switch to the function", async () => {
    const { query, repair } = fake([{}]);
    await expect(repair.set(TOKEN, "demo-fakultet", false)).resolves.toEqual({ status: "saved" });
    expect(query.mock.calls[0]?.[0]).toContain(
      "institution.set_lekta_editor_repair($1::text, $2::boolean)",
    );
    expect(query.mock.calls[0]?.[1]).toEqual(["demo-fakultet", false]);
  });

  it.each([
    ["ZD401", "unauthorized"],
    ["ZD403", "forbidden"],
    ["ZD422", "invalid_input"],
  ])("maps %s to %s", async (code, status) => {
    await expect(fake(failure(code)).repair.set(TOKEN, "demo-fakultet", true)).resolves.toEqual({
      status,
    });
  });

  it("throws anything else", async () => {
    await expect(fake(failure("57014")).repair.set(TOKEN, "demo-fakultet", true)).rejects.toThrow(
      "57014",
    );
  });
});

describe("mine", () => {
  it("reads the caller's own faculty", async () => {
    const { query, repair } = fake([{ enabled: true, changedAt: ROW.changedAt }]);
    await expect(repair.mine(TOKEN)).resolves.toEqual({
      status: "read",
      enabled: true,
      changedAt: ROW.changedAt,
    });
    expect(query.mock.calls[0]?.[0]).toContain("institution.my_lekta_editor_repair()");
  });

  it("maps ZD401 and throws anything else", async () => {
    await expect(fake(failure("ZD401")).repair.mine(TOKEN)).resolves.toEqual({
      status: "unauthorized",
    });
    await expect(fake(failure("ZD403")).repair.mine(TOKEN)).rejects.toThrow("ZD403");
  });
});
