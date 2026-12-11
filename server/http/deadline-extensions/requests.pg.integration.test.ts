// NF-S-PRODULJ-SRV: the five deadline-request routes on a real server over the real database
// (institution.deadline_request and its RPCs): Ana asks, reads and withdraws her requests; Vesna,
// the teacher of Z1, lists them and approves or declines; an approval changes the deadline exactly
// as a manual extension does, in the same transaction; a decline changes nothing; another
// student, another teacher, an administrator, another faculty and an unknown id are the same 404
// (C-23); bad input is 422 and writes nothing. Only the fixtures of db/main/tests (invented people
// and assignments) are used.
import { readFileSync } from "node:fs";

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
const NONE = "00000000-0000-4000-8000-00000000ffff";

type Request = {
  id: string;
  kind: string;
  proposedAt: string;
  reason: string;
  state: string;
  response: string | null;
  decidedAt: string | null;
  studentId?: string;
  decidedBy?: string | null;
  recordId?: string | null;
};
type Body = { request: Request; requests: Request[] };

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
  person: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; body: Body }> {
  const headers: Record<string, string> = {
    cookie: await cookieOf(person),
    origin: ORIGIN,
    "sec-fetch-site": "same-origin",
  };
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: (await res.json()) as Body };
}

const ask = (person: string, assignment: string, body: unknown) =>
  call(person, "POST", `/student/assignments/${assignment}/deadline-requests`, body);
const own = (person: string, assignment: string) =>
  call(person, "GET", `/student/assignments/${assignment}/deadline-requests`);
const withdraw = (person: string, assignment: string, id: string) =>
  call(person, "DELETE", `/student/assignments/${assignment}/deadline-requests/${id}`);
const list = (person: string, assignment: string) =>
  call(person, "GET", `/teacher/assignments/${assignment}/deadline-requests`);
const decide = (person: string, assignment: string, id: string, body: unknown) =>
  call(person, "POST", `/teacher/assignments/${assignment}/deadline-requests/${id}/decision`, body);
/** The deadline that holds for a person on Z1, as the submission reads it. */
async function dueOf(person: string): Promise<string> {
  const { rows } = await db.query<{ due: Date }>(
    "SELECT institution.effective_due_at(pg_temp.id('z1'), pg_temp.id($1)) AS due",
    [person],
  );
  return rows[0]!.due.toISOString();
}

async function counts(): Promise<{ requests: number; extensions: number; exceptions: number }> {
  const { rows } = await db.query<{ requests: string; extensions: string; exceptions: string }>(
    `SELECT (SELECT count(*) FROM institution.deadline_request) AS requests,
            (SELECT count(*) FROM institution.deadline_extension) AS extensions,
            (SELECT count(*) FROM institution.late_submission_exception) AS exceptions`,
  );
  const row = rows[0]!;
  return {
    requests: Number(row.requests),
    extensions: Number(row.extensions),
    exceptions: Number(row.exceptions),
  };
}

describe("deadline requests over the real database", () => {
  it("Ana asks, Vesna approves: the deadline moves as with a manual extension", async () => {
    const proposed = inDays(45);
    const made = await ask("ana", Z1, {
      kind: "extension",
      proposedAt: proposed,
      reason: "  Bolest u obitelji.  ",
    });
    expect(made.status).toBe(201);
    expect(made.body.request).toMatchObject({
      kind: "extension",
      proposedAt: proposed,
      reason: "Bolest u obitelji.",
      state: "pending",
      response: null,
      decidedAt: null,
    });
    // Nothing changes until the teacher decides.
    const before = await dueOf("ana");
    expect(await dueOf("dora")).toBe(before);

    const listed = await list("vesna", Z1);
    expect(listed.status).toBe(200);
    expect(listed.body.requests).toHaveLength(1);
    expect(listed.body.requests[0]).toMatchObject({ reason: "Bolest u obitelji.", recordId: null });

    const decided = await decide("vesna", Z1, made.body.request.id, {
      decision: "approve",
      reasonId: "justified",
      response: "U redu.",
    });
    expect(decided.status).toBe(200);
    expect(decided.body.request).toMatchObject({ state: "approved", response: "U redu." });
    expect(decided.body.request.recordId).toMatch(/^[0-9a-f-]{36}$/u);
    // KONZ-NASTAVA-SRV: asking, listing and the approval: only the approval is recorded.
    expect(recorded()).toEqual([DEADLINE_CHANGED]);
    expect(recordTeaching.mock.calls[0]?.[0]).toEqual(expect.any(String));

    // The same record a manual extension makes: Ana's deadline moves, Dora's does not.
    expect(await dueOf("ana")).toBe(proposed);
    expect(await dueOf("dora")).toBe(before);
    const { rows } = await db.query<{ reason: string; author: boolean }>(
      `SELECT reason_id AS reason, created_by = pg_temp.id('vesna') AS author
         FROM institution.deadline_extension WHERE id = $1`,
      [decided.body.request.recordId],
    );
    expect(rows).toEqual([{ reason: "justified", author: true }]);
    const mine = await own("ana", Z1);
    expect(mine.body.requests[0]).toMatchObject({ state: "approved", response: "U redu." });
    expect(await counts()).toEqual({ requests: 1, extensions: 1, exceptions: 0 });

    // Decided once only.
    expect((await decide("vesna", Z1, made.body.request.id, { decision: "decline" })).status).toBe(
      409,
    );
    expect((await withdraw("ana", Z1, made.body.request.id)).status).toBe(409);
    expect(recorded()).toEqual([DEADLINE_CHANGED]); // the refused decision adds nothing
  });

  it("a declined request changes nothing; a late-submission approval makes the exception", async () => {
    const ext = await ask("ana", Z1, {
      kind: "extension",
      proposedAt: inDays(45),
      reason: "Razlog.",
    });
    const lateAsk = {
      kind: "late_exception",
      proposedAt: inDays(50),
      reason: "Tehnički problem.",
    } as const;
    expect(ext.status).toBe(201);
    // One pending request of either kind (STU-PRODUZENJE-ZAHTJEV).
    expect(
      (await ask("ana", Z1, { kind: "extension", proposedAt: inDays(60), reason: "Opet." })).status,
    ).toBe(409);
    expect((await ask("ana", Z1, lateAsk)).status).toBe(409);

    expect(
      (await decide("vesna", Z1, ext.body.request.id, { decision: "decline", response: "Ne." }))
        .body.request,
    ).toMatchObject({ state: "declined", response: "Ne.", recordId: null });
    expect(await dueOf("ana")).toBe(await dueOf("dora"));
    expect(recordTeaching).not.toHaveBeenCalled(); // a decline moves no deadline

    const late = await ask("ana", Z1, lateAsk); // nothing is pending any more
    expect(late.status).toBe(201);
    const approved = await decide("vesna", Z1, late.body.request.id, {
      decision: "approve",
      reasonId: "technical",
    });
    expect(approved.status).toBe(200);
    expect(recorded()).toEqual([DEADLINE_CHANGED]);
    expect(await counts()).toEqual({ requests: 2, extensions: 0, exceptions: 1 });
    const exception = await call(
      "ana",
      "GET",
      `/student/assignments/${Z1}/late-submission-exceptions`,
    );
    expect(exception.body).toMatchObject({ exceptions: [{ id: approved.body.request.recordId }] });
  });

  it("an approval the extension command refuses is 422 and leaves the request pending", async () => {
    const made = await ask("ana", Z1, { kind: "extension", proposedAt: inDays(40), reason: "R." });
    const ana = (await db.query<{ id: string }>("SELECT pg_temp.id('ana') AS id")).rows[0]!.id;
    const manual = await call("vesna", "POST", `/teacher/assignments/${Z1}/deadline-extensions`, {
      scope: "one",
      studentId: ana,
      dueAt: inDays(41),
      reasonId: "agreement",
    });
    expect(manual.status).toBe(201);
    expect(recorded()).toEqual([DEADLINE_CHANGED]); // the manual extension
    expect(
      (
        await decide("vesna", Z1, made.body.request.id, {
          decision: "approve",
          reasonId: "justified",
        })
      ).status,
    ).toBe(422);
    expect(recorded()).toEqual([DEADLINE_CHANGED]); // the refused approval adds nothing
    expect((await own("ana", Z1)).body.requests[0]?.state).toBe("pending");
    expect(await counts()).toEqual({ requests: 1, extensions: 1, exceptions: 0 });
  });

  it("Ana withdraws her own pending request; nobody else can", async () => {
    const made = await ask("ana", Z1, { kind: "extension", proposedAt: inDays(40), reason: "R." });
    for (const who of ["dora", "vesna", "iva", "tomo"]) {
      expect((await withdraw(who, Z1, made.body.request.id)).status).toBe(404);
    }
    const gone = await withdraw("ana", Z1, made.body.request.id);
    expect(gone.status).toBe(200);
    expect(gone.body.request).toMatchObject({ state: "withdrawn" });
    expect(gone.body.request.decidedAt).not.toBeNull();
    expect((await withdraw("ana", Z1, made.body.request.id)).status).toBe(409);
    expect((await withdraw("ana", Z1, NONE)).status).toBe(404);
    expect(recordTeaching).not.toHaveBeenCalled();
  });

  it("everyone without the relation reads and changes nothing: the same 404", async () => {
    const made = await ask("ana", Z1, {
      kind: "extension",
      proposedAt: inDays(40),
      reason: "Privatno.",
    });
    const id = made.body.request.id;
    // Dora studies Z1 too but reads only her own requests.
    expect(await own("dora", Z1)).toEqual({ status: 200, body: { requests: [] } });
    for (const who of ["marko", "iva", "petra", "nina", "tomo", "boris", "vesna"]) {
      expect((await own(who, Z1)).status, who).toBe(404);
    }
    for (const who of ["marko", "iva", "petra", "lea", "ana", "dora", "tomo"]) {
      expect((await list(who, Z1)).status, who).toBe(404);
      expect(
        (await decide(who, Z1, id, { decision: "approve", reasonId: "justified" })).status,
        who,
      ).toBe(404);
    }
    for (const who of ["vesna", "marko", "iva", "boris", "tomo"]) {
      expect(
        (await ask(who, Z1, { kind: "extension", proposedAt: inDays(40), reason: "R." })).status,
        who,
      ).toBe(404);
    }
    expect(
      (await ask("ana", Z3, { kind: "extension", proposedAt: inDays(40), reason: "R." })).status,
    ).toBe(404);
    expect(
      (await ask("ana", NONE, { kind: "extension", proposedAt: inDays(40), reason: "R." })).status,
    ).toBe(404);
    expect((await list("vesna", NONE)).status).toBe(404);
    expect((await decide("vesna", Z1, NONE, { decision: "decline" })).status).toBe(404);
    expect((await decide("vesna", Z3, id, { decision: "decline" })).status).toBe(404);
    expect(await counts()).toEqual({ requests: 1, extensions: 0, exceptions: 0 });
    expect((await own("ana", Z1)).body.requests[0]?.state).toBe("pending");
    expect(recordTeaching).not.toHaveBeenCalled();
  });

  it("bad input is 422 and writes nothing", async () => {
    const ok = { kind: "extension", proposedAt: inDays(40), reason: "Razlog." };
    for (const bad of [
      { ...ok, kind: "other" },
      { ...ok, proposedAt: inDays(20) },
      { ...ok, proposedAt: inDays(-1) },
      { ...ok, proposedAt: "2027-01-15" },
      { ...ok, reason: "" },
      { ...ok, reason: "   " },
      { ...ok, reason: "x".repeat(501) },
      { ...ok, reason: "a\u0000b" },
      { ...ok, document: "potvrda.pdf" },
    ]) {
      expect((await ask("ana", Z1, bad)).status, JSON.stringify(bad).slice(0, 60)).toBe(422);
    }
    expect(await counts()).toEqual({ requests: 0, extensions: 0, exceptions: 0 });
    const made = await ask("ana", Z1, ok);
    for (const bad of [
      { decision: "approve" },
      { decision: "approve", reasonId: "all" },
      { decision: "decline", reasonId: "justified" },
      { decision: "maybe" },
      { decision: "decline", response: "x".repeat(501) },
      { decision: "decline", response: "   " },
    ]) {
      expect((await decide("vesna", Z1, made.body.request.id, bad)).status).toBe(422);
    }
    expect((await own("ana", Z1)).body.requests[0]?.state).toBe("pending");
    expect(recordTeaching).not.toHaveBeenCalled();
  });
});
