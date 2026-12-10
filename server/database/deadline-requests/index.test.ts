// NF-S-PRODULJ-SRV: the port of deadline requests over a fake withActor. The input is checked
// before the database, the returned row is confirmed inside the transaction, and ZD401, ZD403,
// ZD409 and ZD422 are outcomes; anything else is thrown. Every id, date and text below is invented.
import { describe, expect, it } from "vitest";

import type { ActorTransaction, WithActor } from "../index.ts";

import { createDeadlineRequests, isRequestText } from "./index.ts";

const TOKEN = "izmisljeni-token-studenta-00000000000000001";
const A = "00000000-0000-4000-8000-0000000000a1";
const R = "00000000-0000-4000-8000-0000000000b1";
const S = "00000000-0000-4000-8000-0000000000e1";
const T = "00000000-0000-4000-8000-0000000000c1";
const X = "00000000-0000-4000-8000-0000000000f1";
const PROPOSED = "2027-01-15T23:00:00.000Z";
const AT = new Date("2026-12-10T09:15:00.000Z");

const ownRow = (over: Record<string, unknown> = {}) => ({
  id: R,
  kind: "extension",
  proposedAt: new Date(PROPOSED),
  reason: "Izmišljeni razlog.",
  state: "pending",
  response: null,
  createdAt: AT,
  decidedAt: null,
  ...over,
});
const teacherRow = (over: Record<string, unknown> = {}) => ({
  ...ownRow(),
  studentId: S,
  decidedBy: null,
  recordId: null,
  ...over,
});

function port(answer: unknown) {
  const seen: { text: string; values: readonly unknown[] | undefined }[] = [];
  const withActor = (async (_token, fn) => {
    const tx: ActorTransaction = {
      async query(text, values) {
        seen.push({ text, values });
        if (answer instanceof Error) throw answer;
        return { rows: answer as never[], rowCount: 0 };
      },
    };
    return fn(tx);
  }) as WithActor;
  return { port: createDeadlineRequests(withActor), seen };
}
const sqlError = (code: string) => Object.assign(new Error("izmisljena greska"), { code });
const ask = { assignmentId: A, kind: "extension", proposedAt: PROPOSED, reason: "Razlog." };
const approve = {
  assignmentId: A,
  requestId: R,
  decision: "approve" as const,
  reasonId: "justified",
  response: null,
};

describe("the text of a reason or a response", () => {
  it("is 1 to 500 characters once trimmed, with no control character but a line break or tab", () => {
    expect(isRequestText("Razlog.")).toBe(true);
    expect(isRequestText("Prvi red\nDrugi red\tkraj")).toBe(true);
    expect(isRequestText(`  ${"x".repeat(500)}  `)).toBe(true);
    expect(isRequestText("😀".repeat(500))).toBe(true);
    for (const bad of [
      "",
      "   ",
      "\n\t",
      "x".repeat(501),
      "a\u0000b",
      "a\u001bb",
      "a\u007fb",
      "\ud800",
    ]) {
      expect(isRequestText(bad), JSON.stringify(bad)).toBe(false);
    }
    expect(isRequestText(42)).toBe(false);
  });
});

describe("ask", () => {
  it("refuses bad input before the database; a malformed assignment is not_found", async () => {
    for (const bad of [
      { ...ask, kind: "other" },
      { ...ask, proposedAt: "2027-01-15" },
      { ...ask, proposedAt: "2027-02-30T00:00:00.000Z" },
      { ...ask, reason: "  " },
      { ...ask, reason: "x".repeat(501) },
    ]) {
      const { port: p, seen } = port([ownRow()]);
      expect(await p.ask(TOKEN, bad)).toEqual({ status: "invalid_input" });
      expect(seen).toEqual([]);
    }
    const { port: p, seen } = port([ownRow()]);
    expect(await p.ask(TOKEN, { ...ask, assignmentId: "nije-uuid" })).toEqual({
      status: "not_found",
    });
    expect(seen).toEqual([]);
  });

  it("sends the input to the RPC and returns the pending request", async () => {
    const { port: p, seen } = port([ownRow()]);
    expect(await p.ask(TOKEN, ask)).toEqual({
      status: "created",
      request: {
        id: R,
        kind: "extension",
        proposedAt: PROPOSED,
        reason: "Izmišljeni razlog.",
        state: "pending",
        response: null,
        createdAt: AT.toISOString(),
        decidedAt: null,
      },
    });
    expect(seen[0]?.text).toContain("institution.request_deadline_change(");
    expect(seen[0]?.values).toEqual([A, "extension", PROPOSED, "Razlog."]);
  });

  it("maps the refusals and throws anything else, or a row that is not the request", async () => {
    for (const [code, status] of [
      ["ZD401", "unauthorized"],
      ["ZD403", "not_found"],
      ["ZD409", "conflict"],
      ["ZD422", "invalid_input"],
    ] as const) {
      expect(await port(sqlError(code)).port.ask(TOKEN, ask)).toEqual({ status });
    }
    await expect(port(sqlError("23505")).port.ask(TOKEN, ask)).rejects.toThrow();
    await expect(port([]).port.ask(TOKEN, ask)).rejects.toThrow("unconfirmed");
    await expect(port([ownRow(), ownRow()]).port.ask(TOKEN, ask)).rejects.toThrow("unconfirmed");
    await expect(port([ownRow({ kind: "late_exception" })]).port.ask(TOKEN, ask)).rejects.toThrow();
    await expect(port([ownRow({ state: "approved" })]).port.ask(TOKEN, ask)).rejects.toThrow();
    await expect(port([ownRow({ proposedAt: "x" })]).port.ask(TOKEN, ask)).rejects.toThrow();
  });
});

describe("withdraw and the lists", () => {
  it("withdraws only a confirmed withdrawal; a conflict is an outcome", async () => {
    const done = ownRow({ state: "withdrawn", decidedAt: AT });
    expect(await port([done]).port.withdraw(TOKEN, A, R)).toMatchObject({ status: "withdrawn" });
    expect(await port(sqlError("ZD409")).port.withdraw(TOKEN, A, R)).toEqual({
      status: "conflict",
    });
    expect(await port([done]).port.withdraw(TOKEN, A, "NIJE")).toEqual({ status: "not_found" });
    await expect(port([ownRow()]).port.withdraw(TOKEN, A, R)).rejects.toThrow("unconfirmed");
    await expect(port(sqlError("ZD422")).port.withdraw(TOKEN, A, R)).rejects.toThrow();
  });

  it("reads the lists; a read never answers conflict", async () => {
    expect(await port([ownRow()]).port.listOwn(TOKEN, A)).toMatchObject({ status: "read" });
    expect(await port([teacherRow()]).port.list(TOKEN, A)).toMatchObject({
      status: "read",
      requests: [{ studentId: S, decidedBy: null, recordId: null }],
    });
    expect(await port(sqlError("ZD403")).port.list(TOKEN, A)).toEqual({ status: "not_found" });
    await expect(port(sqlError("ZD409")).port.listOwn(TOKEN, A)).rejects.toThrow();
    await expect(port([teacherRow({ studentId: "x" })]).port.list(TOKEN, A)).rejects.toThrow();
  });
});

describe("decide", () => {
  it("refuses bad input before the database", async () => {
    for (const bad of [
      { ...approve, reasonId: null },
      { ...approve, reasonId: "all" },
      { ...approve, decision: "decline" as const },
      { ...approve, decision: "maybe" as never },
      { ...approve, response: "x".repeat(501) },
    ]) {
      const { port: p, seen } = port([teacherRow()]);
      expect(await p.decide(TOKEN, bad)).toEqual({ status: "invalid_input" });
      expect(seen).toEqual([]);
    }
  });

  it("an approval names its record, a decline none; anything else rolls back", async () => {
    const approved = teacherRow({ state: "approved", decidedBy: T, decidedAt: AT, recordId: X });
    expect(await port([approved]).port.decide(TOKEN, approve)).toMatchObject({
      status: "decided",
      request: { state: "approved", recordId: X },
    });
    const declined = teacherRow({ state: "declined", decidedBy: T, decidedAt: AT });
    const decline = { ...approve, decision: "decline" as const, reasonId: null, response: "Ne." };
    const { port: p, seen } = port([declined]);
    expect(await p.decide(TOKEN, decline)).toMatchObject({ request: { state: "declined" } });
    expect(seen[0]?.values).toEqual([A, R, "decline", null, "Ne."]);
    await expect(
      port([teacherRow({ state: "approved" })]).port.decide(TOKEN, approve),
    ).rejects.toThrow("unconfirmed");
    await expect(port([declined]).port.decide(TOKEN, approve)).rejects.toThrow("unconfirmed");
    expect(await port(sqlError("ZD422")).port.decide(TOKEN, approve)).toEqual({
      status: "invalid_input",
    });
    expect(await port(sqlError("ZD409")).port.decide(TOKEN, approve)).toEqual({
      status: "conflict",
    });
  });
});
