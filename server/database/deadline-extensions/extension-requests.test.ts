// STU-PRODUZENJE-ZAHTJEV: the port of requests for a longer deadline over a fake withActor. The
// input is checked before the database, the returned row is confirmed inside the transaction, and
// ZD401, ZD403, ZD409, ZD410 and ZD422 are outcomes; anything else is thrown. Every id, date and
// text below is invented.
import { describe, expect, it } from "vitest";

import type { ActorTransaction, WithActor } from "../index.ts";

import { createExtensionRequests } from "./extension-requests.ts";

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
  reasonId: "justified",
  note: "Izmišljena napomena.",
  proposedAt: new Date(PROPOSED),
  state: "pending",
  response: null,
  createdAt: AT,
  decidedAt: null,
  ...over,
});
/** The own answer of a caller that names no kind: the published fields only (ARH-E1b). */
const PUBLISHED_OWN = {
  id: R,
  reasonId: "justified",
  note: "Izmišljena napomena.",
  proposedAt: PROPOSED,
  state: "pending",
  response: null,
  createdAt: AT.toISOString(),
  decidedAt: null,
};
const teacherRow = (over: Record<string, unknown> = {}) => ({
  ...ownRow(),
  studentId: S,
  decidedBy: null,
  extensionId: null,
  exceptionId: null,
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
  return { port: createExtensionRequests(withActor), seen };
}
const sqlError = (code: string) => Object.assign(new Error("izmisljena greska"), { code });
const ask = { assignmentId: A, reasonId: "justified", note: "Napomena.", proposedAt: PROPOSED };
const approve = {
  assignmentId: A,
  requestId: R,
  decision: "approve" as const,
  reasonId: "technical" as string | null,
  response: null,
};

describe("ask", () => {
  it("refuses bad input before the database; a malformed assignment is not_found", async () => {
    for (const bad of [
      { ...ask, reasonId: "all" },
      { ...ask, reasonId: "other" },
      { ...ask, proposedAt: "2027-01-15" },
      { ...ask, proposedAt: "2027-02-30T00:00:00.000Z" },
      { ...ask, note: "  " },
      { ...ask, note: "x".repeat(501) },
      { ...ask, note: "a\u0000b" },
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
      request: PUBLISHED_OWN,
    });
    // A named kind is answered with the kind (ARH-E1b).
    expect(await p.ask(TOKEN, { ...ask, kind: "extension" })).toEqual({
      status: "created",
      request: { ...PUBLISHED_OWN, kind: "extension" },
    });
    expect(seen[0]?.text).toContain("institution.request_deadline_extension(");
    expect(seen[0]?.values).toEqual([A, "extension", "justified", "Napomena.", PROPOSED, null]);
  });

  it("sends the kind and the request key in lower case; a replayed key may answer any state", async () => {
    const KEY = "0000000A-0000-4000-8000-0000000000D1";
    const late = { ...ask, kind: "late_exception", requestKey: KEY };
    const { port: p, seen } = port([ownRow({ kind: "late_exception", state: "approved" })]);
    expect(await p.ask(TOKEN, late)).toMatchObject({
      status: "created",
      request: { kind: "late_exception", state: "approved" },
    });
    expect(seen[0]?.values).toEqual([
      A,
      "late_exception",
      "justified",
      "Napomena.",
      PROPOSED,
      KEY.toLowerCase(),
    ]);
    for (const bad of [
      { ...ask, kind: "sve" },
      { ...ask, requestKey: "nije-kljuc" },
      { ...ask, requestKey: 7 as never },
    ]) {
      const refused = port([ownRow()]);
      expect(await refused.port.ask(TOKEN, bad)).toEqual({ status: "invalid_input" });
      expect(refused.seen).toEqual([]);
    }
    // Without a key only a pending row of the asked kind confirms the request.
    await expect(port([ownRow({ kind: "late_exception" })]).port.ask(TOKEN, ask)).rejects.toThrow(
      "unconfirmed",
    );
    await expect(port([ownRow({ kind: "sve" })]).port.ask(TOKEN, late)).rejects.toThrow();
  });

  it("maps the refusals and throws anything else, or a row that is not the request", async () => {
    for (const [code, status] of [
      ["ZD401", "unauthorized"],
      ["ZD403", "not_found"],
      ["ZD409", "conflict"],
      ["ZD410", "not_open"],
      ["ZD422", "invalid_input"],
    ] as const) {
      expect(await port(sqlError(code)).port.ask(TOKEN, ask)).toEqual({ status });
    }
    await expect(port(sqlError("23505")).port.ask(TOKEN, ask)).rejects.toThrow();
    await expect(port([]).port.ask(TOKEN, ask)).rejects.toThrow("unconfirmed");
    await expect(port([ownRow(), ownRow()]).port.ask(TOKEN, ask)).rejects.toThrow("unconfirmed");
    await expect(port([ownRow({ reasonId: "technical" })]).port.ask(TOKEN, ask)).rejects.toThrow();
    await expect(port([ownRow({ state: "approved" })]).port.ask(TOKEN, ask)).rejects.toThrow();
    await expect(port([ownRow({ reasonId: "all" })]).port.ask(TOKEN, ask)).rejects.toThrow();
    await expect(port([ownRow({ proposedAt: "x" })]).port.ask(TOKEN, ask)).rejects.toThrow();
  });
});

describe("the lists", () => {
  it("reads the own requests; a read never answers conflict or not_open", async () => {
    expect(await port([ownRow(), ownRow({ reasonId: null })]).port.listOwn(TOKEN, A)).toMatchObject(
      {
        status: "read",
        requests: [{ id: R }, { reasonId: null }],
      },
    );
    expect(await port([]).port.listOwn(TOKEN, A)).toEqual({ status: "read", requests: [] });
    // The kind of a row never reaches a caller of this list.
    const own = port([ownRow()]);
    expect(await own.port.listOwn(TOKEN, A)).toEqual({ status: "read", requests: [PUBLISHED_OWN] });
    expect(own.seen[0]?.text).toContain("institution.student_deadline_extension_requests(");
    expect(own.seen[0]?.text).not.toContain("kind");
    expect(await port(sqlError("ZD403")).port.listOwn(TOKEN, A)).toEqual({ status: "not_found" });
    expect(await port([]).port.listOwn(TOKEN, "NIJE")).toEqual({ status: "not_found" });
    await expect(port(sqlError("ZD409")).port.listOwn(TOKEN, A)).rejects.toThrow();
    await expect(port(sqlError("ZD410")).port.list(TOKEN, A)).rejects.toThrow();
  });

  it("reads the requests for the teacher with the student, decider and extension", async () => {
    const { port: p, seen } = port([teacherRow()]);
    expect(await p.list(TOKEN, A)).toMatchObject({
      status: "read",
      requests: [{ studentId: S, decidedBy: null, extensionId: null }],
    });
    expect(seen[0]?.text).toContain("institution.deadline_extension_requests(");
    expect(await port(sqlError("ZD401")).port.list(TOKEN, A)).toEqual({ status: "unauthorized" });
    const answer = {
      ...PUBLISHED_OWN,
      studentId: S,
      decidedBy: null,
      extensionId: null,
    };
    expect(await p.list(TOKEN, A)).toEqual({ status: "read", requests: [answer] });
    expect(seen[0]?.text).not.toMatch(/kind|exception_id/u);
    await expect(port([teacherRow({ studentId: "x" })]).port.list(TOKEN, A)).rejects.toThrow();
    await expect(port([teacherRow({ extensionId: "x" })]).port.list(TOKEN, A)).rejects.toThrow();
  });
});

describe("the lists of both kinds (ARH-E1b)", () => {
  it("read the second functions and carry the kind and the exception", async () => {
    const own = port([ownRow({ kind: "late_exception", reasonId: null })]);
    expect(await own.port.listOwnOfBothKinds(TOKEN, A)).toEqual({
      status: "read",
      requests: [{ ...PUBLISHED_OWN, reasonId: null, kind: "late_exception" }],
    });
    expect(own.seen[0]?.text).toContain("institution.student_deadline_extension_requests_v2(");
    const all = port([teacherRow({ kind: "late_exception", exceptionId: X })]);
    expect(await all.port.listOfBothKinds(TOKEN, A)).toMatchObject({
      requests: [{ studentId: S, kind: "late_exception", extensionId: null, exceptionId: X }],
    });
    expect(all.seen[0]?.text).toContain("institution.deadline_extension_requests_v2(");
    expect(await port([]).port.listOfBothKinds(TOKEN, "NIJE")).toEqual({ status: "not_found" });
    expect(await port(sqlError("ZD403")).port.listOwnOfBothKinds(TOKEN, A)).toEqual({
      status: "not_found",
    });
    for (const bad of [{ kind: "sve" }, { exceptionId: "x" }]) {
      await expect(port([teacherRow(bad)]).port.listOfBothKinds(TOKEN, A)).rejects.toThrow();
    }
    await expect(
      port([ownRow({ kind: "sve" })]).port.listOwnOfBothKinds(TOKEN, A),
    ).rejects.toThrow();
  });
});

describe("withdraw", () => {
  it("withdraws an own pending request and maps the refusals", async () => {
    const { port: p, seen } = port([ownRow({ state: "withdrawn" })]);
    expect(await p.withdraw(TOKEN, A, R)).toMatchObject({
      status: "withdrawn",
      request: { id: R, state: "withdrawn" },
    });
    expect(seen[0]?.text).toContain("institution.withdraw_deadline_extension_request(");
    expect(seen[0]?.values).toEqual([A, R]);
    for (const [a, r] of [
      ["NIJE", R],
      [A, "NIJE"],
    ]) {
      const refused = port([]);
      expect(await refused.port.withdraw(TOKEN, a as string, r as string)).toEqual({
        status: "not_found",
      });
      expect(refused.seen).toEqual([]);
    }
    for (const [code, status] of [
      ["ZD401", "unauthorized"],
      ["ZD403", "not_found"],
      ["ZD409", "conflict"],
    ] as const) {
      expect(await port(sqlError(code)).port.withdraw(TOKEN, A, R)).toEqual({ status });
    }
    await expect(port(sqlError("ZD410")).port.withdraw(TOKEN, A, R)).rejects.toThrow();
    await expect(port([ownRow()]).port.withdraw(TOKEN, A, R)).rejects.toThrow("unconfirmed");
    await expect(
      port([ownRow({ id: X, state: "withdrawn" })]).port.withdraw(TOKEN, A, R),
    ).rejects.toThrow("unconfirmed");
  });
});

describe("decide", () => {
  it("refuses bad input before the database", async () => {
    for (const bad of [
      { ...approve, reasonId: "all" },
      { ...approve, decision: "decline" as const },
      { ...approve, decision: "maybe" as never },
      { ...approve, response: "x".repeat(501) },
      { ...approve, kind: "sve" },
    ]) {
      const { port: p, seen } = port([teacherRow()]);
      expect(await p.decide(TOKEN, bad)).toEqual({ status: "invalid_input" });
      expect(seen).toEqual([]);
    }
    expect(await port([]).port.decide(TOKEN, { ...approve, requestId: "NIJE" })).toEqual({
      status: "not_found",
    });
  });

  it("an approval names its extension, a decline none; anything else rolls back", async () => {
    const approved = teacherRow({ state: "approved", decidedBy: T, decidedAt: AT, extensionId: X });
    expect(await port([approved]).port.decide(TOKEN, approve)).toMatchObject({
      status: "decided",
      request: { state: "approved", extensionId: X },
    });
    // The reason may be left to the student's own.
    const fallback = port([approved]);
    await fallback.port.decide(TOKEN, { ...approve, reasonId: null });
    expect(fallback.seen[0]?.values).toEqual([A, R, "approve", null, null]);
    const declined = teacherRow({ state: "declined", decidedBy: T, decidedAt: AT });
    const decline = { ...approve, decision: "decline" as const, reasonId: null, response: "Ne." };
    const { port: p, seen } = port([declined]);
    expect(await p.decide(TOKEN, decline)).toMatchObject({ request: { state: "declined" } });
    expect(seen[0]?.values).toEqual([A, R, "decline", null, "Ne."]);
    await expect(
      port([teacherRow({ state: "approved" })]).port.decide(TOKEN, approve),
    ).rejects.toThrow("unconfirmed");
    await expect(port([declined]).port.decide(TOKEN, approve)).rejects.toThrow("unconfirmed");
    await expect(
      port([{ ...approved, extensionId: X }]).port.decide(TOKEN, decline),
    ).rejects.toThrow("unconfirmed");
    expect(await port(sqlError("ZD422")).port.decide(TOKEN, approve)).toEqual({
      status: "invalid_input",
    });
    expect(await port(sqlError("ZD409")).port.decide(TOKEN, approve)).toEqual({
      status: "conflict",
    });
    expect(await port(sqlError("ZD403")).port.decide(TOKEN, approve)).toEqual({
      status: "not_found",
    });
    // An approved late_exception names its exception and never an extension.
    const lateApproved = teacherRow({
      kind: "late_exception",
      state: "approved",
      decidedBy: T,
      decidedAt: AT,
      exceptionId: X,
    });
    const late = { ...approve, kind: "late_exception" };
    const named = port([lateApproved]);
    expect(await named.port.decide(TOKEN, late)).toMatchObject({
      request: { kind: "late_exception", exceptionId: X, extensionId: null },
    });
    expect(named.seen[0]?.text).toContain("institution.decide_deadline_extension_request_v2(");
    expect(named.seen[0]?.values).toEqual([A, R, "late_exception", "approve", "technical", null]);
    // Without a kind the published function decides, and the answer has neither new field.
    const plain = port([approved]);
    const answer = await plain.port.decide(TOKEN, approve);
    expect(plain.seen[0]?.text).toContain("institution.decide_deadline_extension_request(");
    expect(Object.keys("request" in answer ? answer.request : {}).sort()).toEqual(
      [...Object.keys(PUBLISHED_OWN), "decidedBy", "extensionId", "studentId"].sort(),
    );
    // The row must be of the named kind.
    await expect(port([approved]).port.decide(TOKEN, late)).rejects.toThrow("unconfirmed");
    await expect(
      port([{ ...lateApproved, extensionId: X }]).port.decide(TOKEN, late),
    ).rejects.toThrow("unconfirmed");
    await expect(
      port([{ ...lateApproved, exceptionId: null }]).port.decide(TOKEN, late),
    ).rejects.toThrow("unconfirmed");
    // not_open is the student's ask, never a decision.
    await expect(port(sqlError("ZD410")).port.decide(TOKEN, approve)).rejects.toThrow();
  });
});
