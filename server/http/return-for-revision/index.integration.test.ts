import { afterEach, expect, it, vi } from "vitest";

import type { WithActor } from "../../database/index.ts";
import {
  createDatabases,
  createLayers,
  startServer,
  type Running,
  type TeachingRecord,
} from "../index.ts";

import { createReturnForRevisionRoutesFor } from "./index.ts";

const TOKEN = "R".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const ORIGIN = "https://ductura.example.invalid";
const ID = "00000000-0000-4000-8000-000000000a06";
const DUE = "2026-12-10T12:00:00.000Z";
const AT = "2026-12-03T08:00:00.000Z";

let running: Running | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
});

const RETURNED = {
  outcome: "returned",
  id: ID,
  attempt: 1,
  comment: "Doradi uvod.",
  revisionDueAt: new Date(DUE),
  returnedAt: new Date(AT),
};

type Answer = object[] | Error;

async function serve(answer: Answer | ((sql: string) => Answer)) {
  await running?.close();
  const recordTeaching = vi.fn<TeachingRecord>();
  const query = vi.fn(async (sql: string, _values?: readonly unknown[]) => {
    const rows = typeof answer === "function" ? answer(sql) : answer;
    if (rows instanceof Error) throw rows;
    return rows;
  });
  const withActor: WithActor = (token, run) => {
    expect(token).toBe(TOKEN);
    return run({
      async query<Row>(sql: string, values?: readonly unknown[]) {
        const rows = await query(sql, values);
        return { rows: rows as Row[], rowCount: rows.length };
      },
    });
  };
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createReturnForRevisionRoutesFor({ withActor }, recordTeaching),
  });
  const post = (body: unknown, { origin = ORIGIN, cookie = COOKIE, work = "doc%3Aa" } = {}) =>
    fetch(`http://127.0.0.1:${running!.port}/api/v1/works/${work}/return-for-revision`, {
      method: "POST",
      headers: { origin, cookie, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  return { post, query, recordTeaching };
}

it("returns the work with the comment and the new revision due date", async () => {
  const { post, query, recordTeaching } = await serve([RETURNED]);
  const response = await post({ comment: "Doradi uvod.", revisionDueAt: DUE });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    id: ID,
    state: "returned_for_revision",
    round: 1,
    comment: "Doradi uvod.",
    revisionDueAt: DUE,
    returnedAt: AT,
  });
  expect(query).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining("app.return_work_for_revision($1, $2, $3)"),
    ["doc:a", "Doradi uvod.", DUE],
  );
  // KONZ-NASTAVA-SRV: the accepted return is one action on the work, the session token first.
  expect(recordTeaching.mock.calls.map((call) => call.slice(2))).toEqual([
    ["submission_returned", "work", "doc:a"],
  ]);
  expect(recordTeaching.mock.calls[0]?.[0]).toBe(TOKEN);
});

const SUBMISSION = "00000000-0000-4000-8000-000000000a07";

it("returns the submission the teacher saw, even when no due date was chosen", async () => {
  const { post, query, recordTeaching } = await serve([{ ...RETURNED, revisionDueAt: null }]);
  const response = await post({ comment: RETURNED.comment, expectedSubmissionId: SUBMISSION });
  expect(response.status).toBe(200);
  expect(query).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining("app.return_work_for_revision($1, $2, $3, $4)"),
    ["doc:a", RETURNED.comment, null, SUBMISSION],
  );
  expect(recordTeaching).toHaveBeenCalledTimes(1);
});

it("rejects a stale return without retrying against the latest submission", async () => {
  const { post, query, recordTeaching } = await serve(
    Object.assign(new Error("stale submission"), { code: "ZD409" }),
  );
  const response = await post({
    comment: RETURNED.comment,
    revisionDueAt: DUE,
    expectedSubmissionId: SUBMISSION,
  });
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ code: "conflict" });
  expect(query).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining("app.return_work_for_revision($1, $2, $3, $4)"),
    ["doc:a", RETURNED.comment, DUE, SUBMISSION],
  );
  expect(recordTeaching).not.toHaveBeenCalled();
});

it("takes the revision due date as optional", async () => {
  const { post, query } = await serve([{ ...RETURNED, revisionDueAt: null }]);
  const response = await post({ comment: "Doradi uvod." });
  expect(response.status).toBe(200);
  expect(((await response.json()) as { revisionDueAt: unknown }).revisionDueAt).toBeNull();
  expect(query.mock.calls[0]?.[1]).toEqual(["doc:a", "Doradi uvod.", null]);
});

it("refuses bodies and requests the contract does not accept before the database", async () => {
  const { post, query, recordTeaching } = await serve([RETURNED]);
  expect((await post({})).status).toBe(422);
  expect((await post({ comment: "" })).status).toBe(422);
  expect((await post({ comment: "x".repeat(2001) })).status).toBe(422);
  expect((await post({ comment: "a", revisionDueAt: "2026-12-10T12:00:00" })).status).toBe(422);
  expect((await post({ comment: "a", state: "approved" })).status).toBe(422);
  for (const expectedSubmissionId of [null, "", "bad-id"]) {
    expect((await post({ comment: "a", expectedSubmissionId })).status).toBe(422);
  }
  expect((await post({ comment: "a" }, { origin: "https://other.example.invalid" })).status).toBe(
    403,
  );
  expect((await post({ comment: "a" }, { cookie: "" })).status).toBe(401);
  expect((await post({ comment: "a" }, { work: "%00" })).status).toBe(404);
  expect(query).not.toHaveBeenCalled();
  expect(recordTeaching).not.toHaveBeenCalled();
});

it.each([
  ["unauthorized", 401, "unauthorized"],
  ["invalid", 422, "invalid_input"],
  ["not_found", 404, "not_found"],
  ["forbidden", 403, "forbidden"],
  ["not_submitted", 409, "conflict"],
])("maps the outcome %s to %i", async (outcome, status, code) => {
  const { post, recordTeaching } = await serve([{ outcome }]);
  const response = await post({ comment: "Doradi uvod." });
  expect(response.status).toBe(status);
  expect(await response.json()).toMatchObject({ code });
  expect(recordTeaching).not.toHaveBeenCalled();
});

it("answers 503 on a throw and on an answer the database does not complete", async () => {
  const thrown = await serve(new Error("internal"));
  expect((await thrown.post({ comment: "a" })).status).toBe(503);
  const empty = await serve([]);
  expect((await empty.post({ comment: "a" })).status).toBe(503);
  const odd = await serve([{ outcome: "something-else" }]);
  expect((await odd.post({ comment: "a" })).status).toBe(503);
  for (const { recordTeaching } of [thrown, empty, odd]) {
    expect(recordTeaching).not.toHaveBeenCalled();
  }
});

// ARH-C1: the same requestKey is one return, whatever happened to the answer on the way.
const KEY = "00000000-0000-4000-8000-000000000b01";
const KEYED = { comment: RETURNED.comment, expectedSubmissionId: SUBMISSION, requestKey: KEY };
const OPEN = Object.fromEntries([
  ["outcome", "ok"],
  ["attempt", 1],
  ["revision_due_at", null],
  ["returned_at", new Date(AT)],
]);
const isReturn = (sql: string) => sql.includes("app.return_work_for_revision(");

it("answers a repeated key with the same return, written and recorded once", async () => {
  const { post, query, recordTeaching } = await serve((sql) => [isReturn(sql) ? RETURNED : OPEN]);
  const [first, second] = await Promise.all([post(KEYED), post(KEYED)]);
  const third = await post(KEYED);
  expect([first.status, second.status, third.status]).toEqual([200, 200, 200]);
  const answer = await first.json();
  expect(await second.json()).toEqual(answer);
  expect(await third.json()).toEqual(answer);
  expect(query.mock.calls.filter(([sql]) => isReturn(sql))).toHaveLength(1);
  expect(recordTeaching).toHaveBeenCalledTimes(1);
});

it("refuses the same key for another return and computes another key", async () => {
  const { post, query } = await serve((sql) => [isReturn(sql) ? RETURNED : OPEN]);
  expect((await post(KEYED)).status).toBe(200);
  const unbound = { comment: KEYED.comment, requestKey: KEY };
  for (const body of [{ ...KEYED, comment: "Drugo." }, { ...KEYED, revisionDueAt: DUE }, unbound]) {
    expect((await post(body)).status).toBe(409);
  }
  expect((await post(KEYED, { work: "doc%3Ab" })).status).toBe(409);
  expect(query).toHaveBeenCalledTimes(1);
  expect((await post({ ...KEYED, requestKey: ID })).status).toBe(200);
  expect((await post({ ...KEYED, requestKey: "bad-key" })).status).toBe(422);
  expect(query).toHaveBeenCalledTimes(2);
});

it.each([
  ["not_found", 404],
  ["unauthorized", 401],
  ["something-else", 503],
])("does not send a kept return when the access read says %s", async (outcome, status) => {
  const { post, recordTeaching } = await serve((sql) => [isReturn(sql) ? RETURNED : { outcome }]);
  expect((await post(KEYED)).status).toBe(200);
  const again = await post(KEYED);
  expect(again.status).toBe(status);
  expect(await again.text()).not.toContain(RETURNED.comment);
  expect(recordTeaching).toHaveBeenCalledTimes(1);
});

it("does not keep a refusal, so the same key can be sent again", async () => {
  const answers: Answer[] = [
    Object.assign(new Error("stale submission"), { code: "ZD409" }),
    [{ outcome: "not_submitted" }],
    [RETURNED],
  ];
  const { post, recordTeaching } = await serve(() => answers.shift()!);
  expect((await post(KEYED)).status).toBe(409);
  expect((await post(KEYED)).status).toBe(409);
  expect((await post(KEYED)).status).toBe(200);
  expect(recordTeaching).toHaveBeenCalledTimes(1);
});
