// STU-PRODUZENJE-ZAHTJEV: the four extension-request routes on a real server over the real database
// (institution.deadline_request and its RPCs of migration 20261223010000): Ana asks with a reason
// and a note and reads her requests; Vesna, the teacher of Z1, lists them and approves or
// declines; an approval changes the deadline exactly as a manual extension does, in the same
// transaction; a decline changes nothing; after the deadline the ask is 409 not_open; another
// student, another teacher and an unknown id are the same 404 (C-23); bad input is 422 and writes
// nothing. Only the fixtures of db/main/tests (invented people and assignments) are used.
import { readFileSync } from "node:fs";

import { type TSchema, Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import {
  createDatabases,
  createLayers,
  type Running,
  startServer,
  type TeachingRecord,
} from "../index.ts";

import { createDeadlineExtensionRoutesFor } from "./index.ts";

const institution = readFileSync(
  new URL("../../../db/main/tests/fixtures/institution.inc", import.meta.url),
  "utf8",
);
const ORIGIN = "https://ductura.example.invalid";
const Z1 = "00000000-0000-4000-8000-0000000000a1";
const Z3 = "00000000-0000-4000-8000-0000000000a3";
const Z4 = "00000000-0000-4000-8000-0000000000a4";
const NONE = "00000000-0000-4000-8000-00000000ffff";

type Request = {
  id: string;
  kind?: string;
  reasonId: string | null;
  note: string;
  proposedAt: string;
  state: string;
  response: string | null;
  decidedAt: string | null;
  studentId?: string;
  decidedBy?: string | null;
  extensionId?: string | null;
  exceptionId?: string | null;
};
// The published answers of these routes before ARH-E1b (contract 1.409.0), written out here and not
// taken from the contract: the web client refuses a field it does not know, so an answer to a
// client that did not ask for the kind must keep exactly this shape.
const nullable = (schema: TSchema) => Type.Union([schema, Type.Null()]);
const text = Type.String();
const PUBLISHED_OWN = {
  id: text,
  reasonId: nullable(text),
  note: text,
  proposedAt: text,
  state: text,
  response: nullable(text),
  createdAt: text,
  decidedAt: nullable(text),
};
const strict = (properties: Record<string, TSchema>) =>
  Type.Object(properties, { additionalProperties: false });
const PublishedOwn = strict(PUBLISHED_OWN);
const PublishedTeacher = strict({
  ...PUBLISHED_OWN,
  studentId: text,
  decidedBy: nullable(text),
  extensionId: nullable(text),
});
const OWN_KEYS = Object.keys(PUBLISHED_OWN);
const TEACHER_KEYS = [...OWN_KEYS, "studentId", "decidedBy", "extensionId"];
/** The published shape, closed, with the fields in the published order. */
function expectPublished(request: unknown, who: "student" | "teacher"): void {
  const schema = who === "student" ? PublishedOwn : PublishedTeacher;
  expect([...Value.Errors(schema, request)]).toEqual([]);
  expect(Object.keys(request as object)).toEqual(who === "student" ? OWN_KEYS : TEACHER_KEYS);
}

type Body = { request: Request; requests: Request[]; error?: string };

let db: TestDatabase;
let server: Running | undefined;
let base = "";
let recordTeaching = vi.fn<TeachingRecord>();
const recorded = () => recordTeaching.mock.calls.map((call) => call.slice(2));
const DEADLINE_CHANGED = ["deadline_changed", "assignment", Z1];

// Fixture writes and reads share the rollback-only test transaction.
const withActor: WithActor = async (token, run) => {
  await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
  await db.exec("SET LOCAL ROLE ductus_app");
  try {
    return await run({
      async query<Row>(text: string, values?: readonly unknown[]) {
        const { rows } = await db.query<Row>(text, [...(values ?? [])]);
        return { rows, rowCount: rows.length };
      },
    });
  } finally {
    await db.exec("RESET ROLE");
  }
};

beforeEach(async () => {
  recordTeaching = vi.fn<TeachingRecord>();
  db = await createTestDatabase("main", { authority: true });
  await db.exec(institution);
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: createDeadlineExtensionRoutesFor({ withActor }, recordTeaching),
  });
  base = `http://127.0.0.1:${server.port}/api/v1`;
});
afterEach(async () => {
  await server?.close();
  server = undefined;
  await db.close();
});

async function cookieOf(person: string): Promise<string> {
  const { rows } = await db.query<{ token: string }>("SELECT token FROM tok WHERE name = $1", [
    person,
  ]);
  return `__Host-ductus_session=${rows[0]!.token}`;
}

const inDays = (days: number): string => new Date(Date.now() + days * 86_400_000).toISOString();

async function call(
  person: string | undefined,
  method: string,
  path: string,
  body?: unknown,
  extra: Record<string, string> = {},
): Promise<{ status: number; body: Body }> {
  const headers: Record<string, string> = {
    origin: ORIGIN,
    "sec-fetch-site": "same-origin",
    ...extra,
  };
  if (person !== undefined) headers.cookie = await cookieOf(person);
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: (await res.json()) as Body };
}

const ask = (person: string, assignment: string, body: unknown) =>
  call(person, "POST", `/student/assignments/${assignment}/extension-requests`, body);
const own = (person: string, assignment: string) =>
  call(person, "GET", `/student/assignments/${assignment}/extension-requests`);
const list = (person: string, assignment: string) =>
  call(person, "GET", `/teacher/assignments/${assignment}/extension-requests`);
const ownBoth = (person: string, assignment: string) =>
  call(person, "GET", `/student/assignments/${assignment}/extension-requests-v2`);
const listBoth = (person: string, assignment: string) =>
  call(person, "GET", `/teacher/assignments/${assignment}/extension-requests-v2`);
const decide = (person: string, assignment: string, id: string, body: unknown) =>
  call(
    person,
    "POST",
    `/teacher/assignments/${assignment}/extension-requests/${id}/decision`,
    body,
  );
const withdraw = (person: string, assignment: string, id: string) =>
  call(person, "DELETE", `/student/assignments/${assignment}/extension-requests/${id}`);
const sent = (over: Record<string, unknown> = {}) => ({
  reasonId: "technical",
  note: "  Bolest u obitelji.  ",
  proposedAt: inDays(45),
  ...over,
});
/** The deadline that holds for a person on Z1, as the submission reads it. */
async function dueOf(person: string): Promise<string> {
  const { rows } = await db.query<{ due: Date }>(
    "SELECT institution.effective_due_at(pg_temp.id('z1'), pg_temp.id($1)) AS due",
    [person],
  );
  return rows[0]!.due.toISOString();
}

async function counts(): Promise<{ requests: number; extensions: number }> {
  const { rows } = await db.query<{ requests: string; extensions: string }>(
    `SELECT (SELECT count(*) FROM institution.deadline_request) AS requests,
            (SELECT count(*) FROM institution.deadline_extension) AS extensions`,
  );
  return { requests: Number(rows[0]!.requests), extensions: Number(rows[0]!.extensions) };
}

describe("extension requests over the real database", () => {
  it("Ana asks, reads her request, Vesna lists and approves: the deadline moves", async () => {
    const proposed = inDays(45);
    expect(await own("ana", Z1)).toEqual({ status: 200, body: { requests: [] } });
    const made = await ask("ana", Z1, sent({ proposedAt: proposed }));
    expect(made.status).toBe(201);
    expect(made.body.request).toMatchObject({
      reasonId: "technical",
      note: "Bolest u obitelji.",
      proposedAt: proposed,
      state: "pending",
      response: null,
      decidedAt: null,
    });
    const id = made.body.request.id;
    expect((await own("ana", Z1)).body.requests).toEqual([made.body.request]);
    expect((await own("dora", Z1)).body.requests).toEqual([]);

    // Nothing changes until the teacher decides.
    const before = await dueOf("ana");
    expect(await dueOf("dora")).toBe(before);
    expect(recordTeaching).not.toHaveBeenCalled();

    // A second open request is a conflict.
    expect((await ask("ana", Z1, sent())).body.error).toBe("conflict");
    expect((await ask("ana", Z1, sent())).status).toBe(409);

    const listed = await list("vesna", Z1);
    expect(listed.status).toBe(200);
    expect(listed.body.requests).toHaveLength(1);
    expect(listed.body.requests[0]).toMatchObject({
      id,
      reasonId: "technical",
      state: "pending",
      decidedBy: null,
      extensionId: null,
    });

    const decided = await decide("vesna", Z1, id, { decision: "approve", response: "U redu." });
    expect(decided.status).toBe(200);
    expect(decided.body.request).toMatchObject({
      state: "approved",
      response: "U redu.",
      reasonId: "technical",
    });
    expect(decided.body.request.extensionId).toMatch(/^[0-9a-f-]{36}$/u);
    expect(recorded()).toEqual([DEADLINE_CHANGED]);

    expect(await dueOf("ana")).toBe(proposed);
    expect(await dueOf("dora")).toBe(before);
    const { rows } = await db.query<{ reason: string; author: boolean }>(
      `SELECT reason_id AS reason, created_by = pg_temp.id('vesna') AS author
         FROM institution.deadline_extension WHERE id = $1`,
      [decided.body.request.extensionId],
    );
    expect(rows).toEqual([{ reason: "technical", author: true }]);
    expect((await own("ana", Z1)).body.requests[0]).toMatchObject({
      state: "approved",
      response: "U redu.",
    });
    expect(await counts()).toEqual({ requests: 1, extensions: 1 });

    // Decided once only.
    const again = await decide("vesna", Z1, id, { decision: "decline" });
    expect([again.status, again.body.error]).toEqual([409, "conflict"]);
    expect(recorded()).toEqual([DEADLINE_CHANGED]);
  });

  it("an approval may name its own reason", async () => {
    const made = await ask("ana", Z1, sent());
    const decided = await decide("vesna", Z1, made.body.request.id, {
      decision: "approve",
      reasonId: "agreement",
    });
    expect(decided.status).toBe(200);
    const { rows } = await db.query<{ reason: string }>(
      "SELECT reason_id AS reason FROM institution.deadline_extension WHERE id = $1",
      [decided.body.request.extensionId],
    );
    expect(rows).toEqual([{ reason: "agreement" }]);
  });

  it("a declined request changes nothing and shows the teacher's note; Ana may ask again", async () => {
    const made = await ask("ana", Z1, sent());
    const before = await dueOf("ana");
    const declined = await decide("vesna", Z1, made.body.request.id, {
      decision: "decline",
      response: "Ne.",
    });
    expect(declined.status).toBe(200);
    expect(declined.body.request).toMatchObject({
      state: "declined",
      response: "Ne.",
      extensionId: null,
    });
    expect(declined.body.request.decidedBy).toMatch(/^[0-9a-f-]{36}$/u);
    expect(await dueOf("ana")).toBe(before);
    expect(recordTeaching).not.toHaveBeenCalled();
    expect((await own("ana", Z1)).body.requests[0]).toMatchObject({
      state: "declined",
      response: "Ne.",
    });
    expect(await counts()).toEqual({ requests: 1, extensions: 0 });
    expect((await ask("ana", Z1, sent())).status).toBe(201);
  });

  it("after the deadline the ask is 409 not_open and writes nothing", async () => {
    // Z4 of K1 (assignment versions never change): its deadline passed yesterday.
    await db.exec(
      `INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
       VALUES ('${Z4}', pg_temp.id('k1'), pg_temp.id('fak_a'), 1, pg_temp.id('vesna'));
       INSERT INTO institution.assignment_version (
         assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy,
         ai_purposes, evidence_profile, import_allowed, created_by, institution_id, work_language
       ) VALUES ('${Z4}', 1, 'Z4', 'Upute za izmišljeni zadatak.', 'essay',
                 now() - interval '10 days', now() - interval '1 day', 'partially_allowed',
                 '{proofreading}', 'extended', true, pg_temp.id('vesna'), pg_temp.id('fak_a'), 'hr')`,
    );
    const late = await ask("ana", Z4, sent());
    expect([late.status, late.body.error]).toEqual([409, "not_open"]);
    expect(await counts()).toEqual({ requests: 0, extensions: 0 });
  });

  it("an approval the extension command refuses is 422 and leaves the request pending", async () => {
    const made = await ask("ana", Z1, sent({ proposedAt: inDays(40) }));
    const ana = (await db.query<{ id: string }>("SELECT pg_temp.id('ana') AS id")).rows[0]!.id;
    const manual = await call("vesna", "POST", `/teacher/assignments/${Z1}/deadline-extensions`, {
      scope: "one",
      studentId: ana,
      dueAt: inDays(41),
      reasonId: "agreement",
    });
    expect(manual.status).toBe(201);
    const refused = await decide("vesna", Z1, made.body.request.id, { decision: "approve" });
    expect(refused.status).toBe(422);
    expect(recorded()).toEqual([DEADLINE_CHANGED]); // only the manual extension
    expect((await own("ana", Z1)).body.requests[0]?.state).toBe("pending");
    expect(await counts()).toEqual({ requests: 1, extensions: 1 });
  });

  it("everyone without the relation reads and changes nothing: the same 404", async () => {
    const made = await ask("ana", Z1, sent());
    const id = made.body.request.id;
    for (const who of ["marko", "iva", "petra", "nina", "tomo", "boris", "vesna"]) {
      expect((await own(who, Z1)).status, who).toBe(404);
    }
    for (const who of ["marko", "iva", "petra", "lea", "ana", "dora", "tomo"]) {
      expect((await list(who, Z1)).status, who).toBe(404);
      expect((await decide(who, Z1, id, { decision: "approve" })).status, who).toBe(404);
    }
    for (const who of ["vesna", "marko", "iva", "boris", "tomo"]) {
      expect((await ask(who, Z1, sent())).status, who).toBe(404);
    }
    expect((await ask("ana", Z3, sent())).status).toBe(404);
    expect((await ask("ana", NONE, sent())).status).toBe(404);
    expect((await list("vesna", NONE)).status).toBe(404);
    expect((await decide("vesna", Z1, NONE, { decision: "decline" })).status).toBe(404);
    expect((await decide("vesna", Z3, id, { decision: "decline" })).status).toBe(404);
    expect(await counts()).toEqual({ requests: 1, extensions: 0 });
    expect((await own("ana", Z1)).body.requests[0]?.state).toBe("pending");
    expect(recordTeaching).not.toHaveBeenCalled();
  });

  it("a request made on the deprecated route is the same row: listed with its kind, no reason", async () => {
    const other = await call("ana", "POST", `/student/assignments/${Z1}/deadline-requests`, {
      kind: "late_exception",
      proposedAt: inDays(50),
      reason: "Tehnički problem.",
    });
    expect(other.status).toBe(201);
    const id = other.body.request.id;
    expect((await ownBoth("ana", Z1)).body.requests).toMatchObject([
      { id, kind: "late_exception", reasonId: null, state: "pending" },
    ]);
    expect((await listBoth("vesna", Z1)).body.requests).toMatchObject([
      { id, kind: "late_exception", reasonId: null },
    ]);
    // N-13: without the student's reason an approval needs the teacher's own.
    const kind = "late_exception";
    expect((await decide("vesna", Z1, id, { decision: "approve", kind })).status).toBe(422);
    expect((await decide("vesna", Z1, id, { decision: "decline", kind })).status).toBe(200);
  });

  it("a client that does not ask for the kind gets the published answers, also beside a late_exception request", async () => {
    // Dora has a late_exception request through this route, Ana one through the deprecated route
    // that is declined, then an extension.
    const late = await ask("dora", Z1, sent({ kind: "late_exception", proposedAt: inDays(50) }));
    expect(late.status).toBe(201);
    const old = await call("ana", "POST", `/student/assignments/${Z1}/deadline-requests`, {
      kind: "late_exception",
      proposedAt: inDays(50),
      reason: "Tehnički problem.",
    });
    expect(old.status).toBe(201);
    const declined = await decide("vesna", Z1, old.body.request.id, {
      decision: "decline",
      kind: "late_exception",
    });
    expect(declined.status).toBe(200);

    const made = await ask("ana", Z1, sent());
    expect(made.status).toBe(201);
    expectPublished(made.body.request, "student");
    const id = made.body.request.id;

    const mine = await own("ana", Z1);
    expect(mine.body.requests.map((r) => r.id)).toEqual([id]);
    mine.body.requests.forEach((r) => expectPublished(r, "student"));
    expect(await own("dora", Z1)).toEqual({ status: 200, body: { requests: [] } });
    const all = await list("vesna", Z1);
    expect(all.body.requests.map((r) => r.id)).toEqual([id]);
    all.body.requests.forEach((r) => expectPublished(r, "teacher"));

    // The web joins this list with the late exceptions of the other one: no id is in both.
    const joined = await call("vesna", "GET", `/teacher/assignments/${Z1}/deadline-requests`);
    const lates = joined.body.requests.filter((r) => r.kind === "late_exception").map((r) => r.id);
    expect(lates.sort()).toEqual([late.body.request.id, old.body.request.id].sort());
    expect(lates).not.toContain(id);

    // A late_exception request, pending or decided, is unknown to a decision without the kind.
    for (const other of [late.body.request.id, old.body.request.id]) {
      for (const body of [{ decision: "approve" }, { decision: "decline" }]) {
        expect((await decide("vesna", Z1, other, body)).status).toBe(404);
      }
    }
    const decided = await decide("vesna", Z1, id, { decision: "approve" });
    expect(decided.status).toBe(200);
    expectPublished(decided.body.request, "teacher");
    (await list("vesna", Z1)).body.requests.forEach((r) => expectPublished(r, "teacher"));

    // Asked for, both kinds are there with the kind and the exception.
    expect((await ownBoth("ana", Z1)).body.requests.map((r) => r.kind)).toEqual([
      "late_exception",
      "extension",
    ]);
    const both = (await listBoth("vesna", Z1)).body.requests;
    expect(both).toHaveLength(3);
    for (const r of both) expect(Object.keys(r)).toEqual([...TEACHER_KEYS, "kind", "exceptionId"]);
  });

  it("the lists of both kinds are for the same people only", async () => {
    await ask("ana", Z1, sent({ kind: "late_exception", proposedAt: inDays(50) }));
    for (const who of ["marko", "iva", "petra", "nina", "tomo", "boris", "vesna"]) {
      expect((await ownBoth(who, Z1)).status, who).toBe(404);
    }
    for (const who of ["marko", "iva", "petra", "lea", "ana", "dora", "tomo"]) {
      expect((await listBoth(who, Z1)).status, who).toBe(404);
    }
    expect((await ownBoth("dora", Z1)).body.requests).toEqual([]);
    expect((await listBoth("vesna", Z3)).status).toBe(404);
    for (const who of ["student", "teacher"]) {
      const path = `/${who}/assignments/${Z1}/extension-requests-v2`;
      expect((await call(undefined, "GET", path)).status).toBe(401);
      const site = { "sec-fetch-site": "cross-site" };
      expect((await call("ana", "GET", path, undefined, site)).status).toBe(403);
    }
  });

  it("a late exception keeps its N-13 reason and an approval makes the exception", async () => {
    const before = await dueOf("ana");
    const made = await ask("ana", Z1, sent({ kind: "late_exception", proposedAt: inDays(50) }));
    expect(made).toMatchObject({
      status: 201,
      body: { request: { kind: "late_exception", reasonId: "technical", state: "pending" } },
    });
    const decided = await decide("vesna", Z1, made.body.request.id, {
      decision: "approve",
      kind: "late_exception",
    });
    expect(decided.status).toBe(200);
    expect(decided.body.request).toMatchObject({
      kind: "late_exception",
      state: "approved",
      extensionId: null,
    });
    expect(decided.body.request.exceptionId).toMatch(/^[0-9a-f-]{36}$/u);
    // A late exception allows a late submission; the deadline itself does not move.
    expect(await dueOf("ana")).toBe(before);
    expect(await counts()).toEqual({ requests: 1, extensions: 0 });
    expect((await ask("ana", Z1, sent({ kind: "sve" }))).status).toBe(422);
  });

  it("a repeated request key answers the same row; the key with another body is 409", async () => {
    const KEY = "0000000A-0000-4000-8000-0000000000D1";
    const body = sent({ requestKey: KEY, proposedAt: inDays(45) });
    const first = await ask("ana", Z1, body);
    const again = await ask("ana", Z1, { ...body, requestKey: KEY.toLowerCase() });
    expect(first.status).toBe(201);
    expect(again.status).toBe(201);
    expect(again.body.request).toEqual(first.body.request);
    expect((await ask("ana", Z1, { ...body, note: "Druga napomena." })).status).toBe(409);
    expect((await ask("ana", Z1, sent({ requestKey: "nije-kljuc" }))).status).toBe(422);
    // The answer follows the request: after the decision the key reads the decided row.
    await decide("vesna", Z1, first.body.request.id, { decision: "decline" });
    expect((await ask("ana", Z1, body)).body.request.state).toBe("declined");
    expect(await counts()).toEqual({ requests: 1, extensions: 0 });
  });

  it("Ana withdraws her pending request once; nobody else can", async () => {
    const made = await ask("ana", Z1, sent());
    const id = made.body.request.id;
    for (const who of ["marko", "vesna", "iva"]) {
      expect((await withdraw(who, Z1, id)).status, who).toBe(404);
    }
    expect((await withdraw("ana", Z3, id)).status).toBe(404);
    expect((await withdraw("ana", Z1, NONE)).status).toBe(404);
    expect(
      await call(undefined, "DELETE", `/student/assignments/${Z1}/extension-requests/${id}`),
    ).toMatchObject({ status: 401 });
    const gone = await withdraw("ana", Z1, id);
    expect(gone).toMatchObject({ status: 200, body: { request: { id, state: "withdrawn" } } });
    expect((await withdraw("ana", Z1, id)).status).toBe(409);
    expect((await decide("vesna", Z1, id, { decision: "decline" })).status).toBe(409);
    // A withdrawn request no longer blocks a new one.
    expect((await ask("ana", Z1, sent())).status).toBe(201);
    expect(recordTeaching).not.toHaveBeenCalled();
  });

  it("bad input is 422 and writes nothing", async () => {
    for (const bad of [
      sent({ reasonId: "all" }),
      sent({ reasonId: "other" }),
      sent({ reasonId: undefined }),
      sent({ proposedAt: inDays(20) }),
      sent({ proposedAt: inDays(-1) }),
      sent({ proposedAt: "2027-01-15" }),
      sent({ note: "" }),
      sent({ note: "   " }),
      sent({ note: "x".repeat(501) }),
      sent({ note: "a\u0000b" }),
      sent({ document: "potvrda.pdf" }),
    ]) {
      expect((await ask("ana", Z1, bad)).status, JSON.stringify(bad).slice(0, 60)).toBe(422);
    }
    expect(await counts()).toEqual({ requests: 0, extensions: 0 });
    const made = await ask("ana", Z1, sent());
    for (const bad of [
      { decision: "approve", reasonId: "all" },
      { decision: "decline", reasonId: "technical" },
      { decision: "maybe" },
      { decision: "decline", response: "x".repeat(501) },
      { decision: "decline", response: "   " },
    ]) {
      expect((await decide("vesna", Z1, made.body.request.id, bad)).status).toBe(422);
    }
    expect((await own("ana", Z1)).body.requests[0]?.state).toBe("pending");
    expect(recordTeaching).not.toHaveBeenCalled();
  });

  it("a cross-site read is 403 and a call without a session is 401", async () => {
    const site = { "sec-fetch-site": "cross-site" };
    expect(
      (await call("ana", "GET", `/student/assignments/${Z1}/extension-requests`, undefined, site))
        .status,
    ).toBe(403);
    expect(
      (await call("vesna", "GET", `/teacher/assignments/${Z1}/extension-requests`, undefined, site))
        .status,
    ).toBe(403);
    expect(
      (await call(undefined, "GET", `/student/assignments/${Z1}/extension-requests`)).status,
    ).toBe(401);
    expect(
      (await call(undefined, "GET", `/teacher/assignments/${Z1}/extension-requests`)).status,
    ).toBe(401);
    expect(
      (await call(undefined, "POST", `/student/assignments/${Z1}/extension-requests`, sent()))
        .status,
    ).toBe(401);
    expect(
      (
        await call(
          undefined,
          "POST",
          `/teacher/assignments/${Z1}/extension-requests/${NONE}/decision`,
          { decision: "decline" },
        )
      ).status,
    ).toBe(401);
    expect(await counts()).toEqual({ requests: 0, extensions: 0 });
  });
});
