import { Value } from "@sinclair/typebox/value";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

import {
  OPERATOR_ACTION_OUTCOMES,
  OPERATOR_ACTIONS,
  OPERATOR_ACTIONS_SECOND,
  opsOperatorActionsSecondGet,
} from "../../contracts/index.ts";
import {
  OPERATOR_ACTION_KINDS,
  OPERATOR_ACTION_KINDS_SECOND,
  OPERATOR_ACTION_RESULTS,
  type ActorTransaction,
  type WithActor,
} from "../../database/index.ts";

import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { createOperatorActionRoutesFor } from "./index.ts";

// NF-O-DNEVNIK-SRV. Step 8 is the real one: `server` lists every account as an
// operator with a confirmed second factor, `closed` has no operator list. The
// database is a fake that answers by the function a statement calls, as the
// database would; `coded` makes it refuse. All ids and times are invented.
const OPS = "/api/v1/ops/operator-actions";
const INSTITUTION = "/api/v1/institution/operator-actions";
const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "O".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const OPERATOR = "acc00000-0000-4000-8000-0000000000f1";
const FAK_A = "0e1f2a3b-4c5d-4e6f-8a7b-9c0d1e2f3a01";
const FAK_B = "0e1f2a3b-4c5d-4e6f-8a7b-9c0d1e2f3a02";
const AT = new Date("2026-12-10T09:00:00.000Z");
const LATER = new Date("2026-12-10T10:00:00.000Z");

type Statement = { text: string; values: unknown[] | undefined };
const statements: Statement[] = [];
const answer = vi.fn<(text: string, values: unknown[] | undefined) => unknown>();
const withActor: WithActor = (token, work) => {
  expect(token).toBe(TOKEN);
  return work({
    query: async (text: string, values?: unknown[]) => {
      statements.push({ text, values });
      const result = answer(text, values);
      if (result instanceof Error) throw result;
      return { rows: result } as never;
    },
  } as ActorTransaction);
};
let server: Running;
let closed: Running;

const coded = (code: string) => Object.assign(new Error(code), { code });
const called = (fn: string) => statements.filter((s) => s.text.includes(fn));

const row = (over: Record<string, unknown> = {}) => ({
  entryId: "e0e00000-0000-4000-8000-000000000001",
  operatorId: OPERATOR,
  action: "institution_onboarding",
  outcome: "succeeded",
  at: AT,
  institutionId: FAK_A,
  ...over,
});
const ALARM_ROW = row({
  entryId: "e0e00000-0000-4000-8000-000000000002",
  action: "alarm",
  at: LATER,
  institutionId: null,
});

/** The database: the operator's read and the administrator's both pass unless refused. */
function database(refuse: { log?: unknown; institution?: unknown } = {}) {
  answer.mockImplementation((text, values) => {
    if (text.includes("app.operator_action_log(")) {
      if (refuse.log !== undefined) return refuse.log;
      const [institutionId] = values ?? [];
      return institutionId === null ? [ALARM_ROW, row()] : [row()];
    }
    if (text.includes("app.institution_operator_action_log(")) {
      return refuse.institution ?? [row()];
    }
    return new Error(`unexpected statement: ${text}`);
  });
}

async function start(layers: Parameters<typeof createLayers>[0]): Promise<Running> {
  return startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers(layers),
    databases: createDatabases(),
    routes: createOperatorActionRoutesFor({ withActor }),
  });
}

beforeAll(async () => {
  server = await start({
    expectedOrigin: ORIGIN,
    operators: async () => "listed",
    secondFactor: async () => "confirmed",
  });
  closed = await start({ expectedOrigin: ORIGIN });
});
afterAll(async () => {
  await server.close();
  await closed.close();
});
beforeEach(() => {
  answer.mockReset();
  statements.length = 0;
});

type Answer = { entries: unknown[]; truncated: boolean; code: string };
const bodyOf = async (response: Response): Promise<Answer> => (await response.json()) as Answer;

function get(path: string, headers: Record<string, string> = { cookie: COOKIE }, at = server) {
  return fetch(`http://127.0.0.1:${at.port}${path}`, { headers });
}

it("the contract, the adapter and the database know the same actions and outcomes", () => {
  expect([...OPERATOR_ACTION_KINDS]).toEqual([...OPERATOR_ACTIONS]);
  expect([...OPERATOR_ACTION_KINDS_SECOND]).toEqual([...OPERATOR_ACTIONS_SECOND]);
  expect([...OPERATOR_ACTION_RESULTS]).toEqual([...OPERATOR_ACTION_OUTCOMES]);
});

it("the operator reads every row, newest first (200)", async () => {
  database();
  const response = await get(OPS);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await bodyOf(response)).toEqual({
    entries: [
      { ...ALARM_ROW, at: LATER.toISOString() },
      { ...row(), at: AT.toISOString() },
    ],
    truncated: false,
  });
  // The limit asks one more than the page, to tell more exist.
  expect(called("app.operator_action_log(").map((s) => s.values)).toEqual([
    [null, 1001, [...OPERATOR_ACTIONS]],
  ]);
});

it("the operator reads one institution's rows (200)", async () => {
  database();
  const response = await get(`${OPS}?institutionId=${FAK_A}`);
  expect(response.status).toBe(200);
  expect((await bodyOf(response)).entries).toEqual([{ ...row(), at: AT.toISOString() }]);
  expect(called("app.operator_action_log(").map((s) => s.values)).toEqual([
    [FAK_A, 1001, [...OPERATOR_ACTIONS]],
  ]);
});

it("a row of another institution in a filtered read is a fault, never shown (503)", async () => {
  database({ log: [row({ institutionId: FAK_B })] });
  const response = await get(`${OPS}?institutionId=${FAK_A}`);
  expect(response.status).toBe(503);
});

it("more rows than the page are truncated", async () => {
  database({
    log: Array.from({ length: 1001 }, (_, i) =>
      row({ entryId: `e0e00000-0000-4000-8000-${String(i).padStart(12, "0")}` }),
    ),
  });
  const body = await bodyOf(await get(OPS));
  expect(body.entries).toHaveLength(1000);
  expect(body.truncated).toBe(true);
});

it("the administrator reads its own institution's rows (200)", async () => {
  database();
  const response = await get(INSTITUTION);
  expect(response.status).toBe(200);
  expect(await bodyOf(response)).toEqual({
    entries: [{ ...row(), at: AT.toISOString() }],
    truncated: false,
  });
  expect(called("app.institution_operator_action_log(").map((s) => s.values)).toEqual([
    [1001, [...OPERATOR_ACTIONS]],
  ]);
});

it("the administrator never gets a row without an institution, or of two (503)", async () => {
  database({ institution: [ALARM_ROW] });
  expect((await get(INSTITUTION)).status).toBe(503);
  database({ institution: [row(), row({ institutionId: FAK_B })] });
  expect((await get(INSTITUTION)).status).toBe(503);
});

it("answers 401 without a session, on both routes, before the database", async () => {
  database();
  const ops = await get(OPS, {});
  expect(ops.status).toBe(401);
  expect((await bodyOf(ops)).code).toBe("unauthenticated");
  const institution = await get(INSTITUTION, {});
  expect(institution.status).toBe(401);
  expect((await bodyOf(institution)).code).toBe("unauthorized");
  expect(statements).toEqual([]);
});

it("step 8 keeps an account off the operator list out: 403 before the database", async () => {
  database();
  expect((await get(OPS, { cookie: COOKIE }, closed)).status).toBe(403);
  expect(statements).toEqual([]);
});

it("the administrator's read is no operator path: step 8 does not stop it", async () => {
  database();
  expect((await get(INSTITUTION, { cookie: COOKIE }, closed)).status).toBe(200);
});

it("the database's refusal of a non-operator or a non-administrator is 403", async () => {
  database({ log: coded("ZD403"), institution: coded("ZD403") });
  expect((await get(OPS)).status).toBe(403);
  expect((await get(INSTITUTION)).status).toBe(403);
});

it("an expired session the database no longer knows is 401", async () => {
  database({ log: coded("ZD401"), institution: coded("ZD401") });
  expect((await get(OPS)).status).toBe(401);
  expect((await get(INSTITUTION)).status).toBe(401);
});

it("an unknown institution is 404", async () => {
  database({ log: coded("ZD404") });
  const response = await get(`${OPS}?institutionId=00000000-0000-4000-8000-0000000000ff`);
  expect(response.status).toBe(404);
  expect((await bodyOf(response)).code).toBe("not_found");
});

it("the administrator's route knows no 404: a ZD404 there is a fault (503)", async () => {
  database({ institution: coded("ZD404") });
  expect((await get(INSTITUTION)).status).toBe(503);
});

it.each([
  ["an unknown parameter", `${OPS}?limit=5`],
  ["a malformed institution", `${OPS}?institutionId=FAK-A`],
  ["an uppercase institution", `${OPS}?institutionId=${FAK_A.toUpperCase()}`],
  ["an empty institution", `${OPS}?institutionId=`],
  ["a repeated institution", `${OPS}?institutionId=${FAK_A}&institutionId=${FAK_A}`],
  ["any query on the administrator's route", `${INSTITUTION}?institutionId=${FAK_B}`],
])("%s is 422, before the database", async (_why, path) => {
  database();
  const response = await get(path);
  expect(response.status).toBe(422);
  expect((await bodyOf(response)).code).toBe("invalid_input");
  expect(statements).toEqual([]);
});

it("a cross-site read is 403", async () => {
  database();
  for (const path of [OPS, INSTITUTION]) {
    expect((await get(path, { cookie: COOKIE, "sec-fetch-site": "cross-site" })).status).toBe(403);
  }
  expect(statements).toEqual([]);
});

it.each([
  ["an unknown action", [row({ action: "deleted_everything" })]],
  ["an unknown outcome", [row({ outcome: "maybe" })]],
  ["a time that is no Date", [row({ at: "2026-12-10" })]],
  ["an operator that is no UUID", [row({ operatorId: "lea" })]],
  ["a failing database", new Error("connection reset")],
])("%s is 503", async (_why, answer) => {
  database({ log: answer, institution: answer });
  expect((await get(OPS)).status).toBe(503);
  expect((await get(INSTITUTION)).status).toBe(503);
});

// ARH-S9d: the second version of both routes publishes every kind the log
// holds; the first keeps the kinds of its closed contract.
const NEW_KINDS = OPERATOR_ACTIONS_SECOND.filter(
  (kind) => !(OPERATOR_ACTIONS as readonly string[]).includes(kind),
);

it.each(NEW_KINDS)("%s is published by the second version only", async (action) => {
  database({ log: [row({ action })], institution: [row({ action })] });
  for (const path of [OPS, INSTITUTION]) {
    expect((await get(path)).status).toBe(503);
    const response = await get(`${path}-v2`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect((await bodyOf(response)).entries).toMatchObject([{ action }]);
  }
});

it("the second version asks the database for exactly the kinds it publishes", async () => {
  database();
  await get(`${OPS}-v2?institutionId=${FAK_A}`);
  await get(`${INSTITUTION}-v2`);
  expect(NEW_KINDS).toHaveLength(3);
  expect(statements.map((s) => s.values)).toEqual([
    [FAK_A, 1001, [...OPERATOR_ACTIONS_SECOND]],
    [1001, [...OPERATOR_ACTIONS_SECOND]],
  ]);
});

it("the second version refuses as the first does", async () => {
  database({ log: coded("ZD403"), institution: coded("ZD403") });
  for (const path of [`${OPS}-v2`, `${INSTITUTION}-v2`]) {
    expect((await get(path, {})).status).toBe(401);
    expect((await get(path)).status).toBe(403);
    expect((await get(`${path}?od=1`)).status).toBe(422);
  }
  statements.length = 0;
  expect((await get(`${OPS}-v2`, undefined, closed)).status).toBe(403);
  expect(statements).toEqual([]);
});

it("the operator reads the second version whole, old and new kinds alike (200)", async () => {
  const kinds = [...OPERATOR_ACTIONS_SECOND];
  database({ log: kinds.map((action) => row({ action })) });
  const first = await get(`${OPS}-v2`);
  expect(first.status).toBe(200);
  expect(first.headers.get("cache-control")).toBe("no-store");
  const body = await bodyOf(first);
  expect(Value.Check(opsOperatorActionsSecondGet.responses[0]!.body!, body)).toBe(true);
  expect(body.entries).toMatchObject(kinds.map((action) => ({ action })));
  expect(body.truncated).toBe(false);
});
