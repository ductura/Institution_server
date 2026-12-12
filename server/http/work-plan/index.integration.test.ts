// SRV-F4-PM2-R15: the HTTP edge of the plan of a work over a scripted
// transaction. Who may is the database's (db/main/tests/261); this checks the
// edge: session, work id, media type, body shape and the closed answers.
// Invented data only.
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createWorkPlanRoutesFor } from "./index.ts";

const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "A".repeat(43);
const AT = new Date("2026-11-26T09:00:00.000Z");
const NODE = "1f0e2d3c-4b5a-4968-8776-655443322110";
const PLAN = {
  question: "Izmišljeno pitanje rada?",
  purposes: [{ nodeId: NODE, purpose: "Izmišljena svrha." }],
  terms: [{ term: "Pojam", definition: "Izmišljena definicija.", kind: "term" }],
};
const ROW = { ...PLAN, updatedAt: AT };
const STATE = { ...PLAN, updatedAt: AT.toISOString() };

const query = vi.fn<ActorTransaction["query"]>();
const withActor: WithActor = (_token, run) => run({ query: query as ActorTransaction["query"] });
let server: Running;

beforeEach(async () => {
  query.mockReset();
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: createWorkPlanRoutesFor({ withActor }),
  });
});
afterEach(() => server.close());

const plan = (id = "izmisljeni-rad") => `http://127.0.0.1:${server.port}/api/v1/works/${id}/plan`;
const cookie = { cookie: `__Host-ductus_session=${TOKEN}` };
const put = (body: unknown, url = plan(), headers: Record<string, string> = {}) =>
  fetch(url, {
    method: "PUT",
    headers: { origin: ORIGIN, "content-type": "application/json", ...cookie, ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

it("reads no plan as a null question, empty lists and a null instant", async () => {
  query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
  const empty = await fetch(plan(), { headers: cookie });
  expect(empty.status).toBe(200);
  expect(await empty.json()).toEqual({ question: null, purposes: [], terms: [], updatedAt: null });
  query.mockResolvedValueOnce({ rows: [ROW], rowCount: 1 });
  expect(await (await fetch(plan(), { headers: cookie })).json()).toEqual(STATE);
  expect(query.mock.calls[1]![0]).toMatch(/collaboration\.get_work_plan\(\$1\)/);
  expect(query.mock.calls[1]![1]).toEqual(["izmisljeni-rad"]);
});

// SRV-PLAN-V1-ZATVORI: work.plan.put is closed. 401, then 404 for the relation as
// the database reads it, and only then 410 route_retired; the body is never read
// and the old write RPC is never called.
const RETIRED = {
  error: "route_retired",
  code: "route_retired",
  messageKey: "errors.routeRetired",
  status: 410,
};

it("answers the old write 410 route_retired once the relation is read, and writes nothing", async () => {
  for (const body of [PLAN, { question: null, purposes: [], terms: [] }, "{", { x: 1 }]) {
    query.mockResolvedValueOnce({ rows: [ROW], rowCount: 1 });
    const closed = await put(body);
    expect(closed.status).toBe(410);
    expect(closed.headers.get("connection")).toBe("close");
    expect(await closed.json()).toMatchObject(RETIRED);
  }
  // A work never written is the owner's too: still 410, never a write.
  query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
  expect((await put(PLAN)).status).toBe(410);
  expect(query).toHaveBeenCalledTimes(5);
  for (const [sql, params] of query.mock.calls) {
    expect(sql).toMatch(/collaboration\.get_work_plan\(\$1\)/);
    expect(sql).not.toMatch(/put_work_plan/);
    expect(params).toEqual(["izmisljeni-rad"]);
  }
});

it("the old write is 410 whatever its media type, once the session and the relation hold", async () => {
  query.mockResolvedValueOnce({ rows: [ROW], rowCount: 1 });
  expect((await put(PLAN, plan(), { "content-type": "text/plain" })).status).toBe(410);
});

it.each([
  ["question with a space at its end", { ...PLAN, question: "Pitanje " }],
  ["empty question", { ...PLAN, question: "" }],
  ["question of two lines", { ...PLAN, question: "Dva\nretka" }],
  ["question over 300", { ...PLAN, question: "a".repeat(301) }],
  ["question missing", { purposes: [], terms: [] }],
  ["unknown key", { ...PLAN, extra: 1 }],
  ["purpose at a malformed block", { ...PLAN, purposes: [{ nodeId: "x", purpose: "Svrha." }] }],
  ["empty purpose", { ...PLAN, purposes: [{ nodeId: NODE, purpose: "" }] }],
  [
    "purpose that quotes the text",
    { ...PLAN, purposes: [{ nodeId: NODE, purpose: "S.", quote: "q" }] },
  ],
  ["unknown term kind", { ...PLAN, terms: [{ term: "A", definition: "B", kind: "other" }] }],
  ["term over 80", { ...PLAN, terms: [{ term: "t".repeat(81), definition: "B", kind: "term" }] }],
  [
    "definition over 500",
    { ...PLAN, terms: [{ term: "A", definition: "d".repeat(501), kind: "term" }] },
  ],
  [
    "201 purposes",
    {
      ...PLAN,
      purposes: Array.from({ length: 201 }, (_, i) => ({
        nodeId: `1f0e2d3c-4b5a-4968-8776-${String(i).padStart(12, "0")}`,
        purpose: "S.",
      })),
    },
  ],
  ["terms not an array", { ...PLAN, terms: {} }],
])("refuses a plan with a %s as 422 and never reaches the database", async (_name, body) => {
  const refused = await put({ ...body, expectedStateVersion: "1" }, planState());
  expect(refused.status).toBe(422);
  expect(((await refused.json()) as { code: string }).code).toBe("invalid_input");
  expect(query).not.toHaveBeenCalled();
});

it("answers the closed refusals of the port: 401, 404 for the relation, 422 and 503", async () => {
  for (const [code, status, closed] of [
    ["ZD401", 401, 401],
    ["ZD403", 404, 404],
    // The read never refuses a plan; were it to, the closed write is no 422.
    ["ZD422", 422, 503],
    ["XX000", 503, 503],
  ] as const) {
    query.mockRejectedValueOnce(Object.assign(new Error("secret text"), { code }));
    const response = await put(PLAN);
    // 401 and 404 come before 410: a closed route tells nobody whose work exists.
    expect(response.status).toBe(closed);
    expect(JSON.stringify(await response.json())).not.toContain("secret text");
    query.mockRejectedValueOnce(Object.assign(new Error("secret text"), { code }));
    expect((await fetch(plan(), { headers: cookie })).status).toBe(status);
  }
});

it("a read that fails at the edge of the closed write is 503 and reported, never 410", async () => {
  query.mockResolvedValueOnce({ rows: [{ ...ROW, terms: "x" }], rowCount: 1 });
  expect((await put(PLAN)).status).toBe(503);
});

it("a row of an unexpected shape is 503, never passed on", async () => {
  query.mockResolvedValueOnce({ rows: [{ ...ROW, terms: "x" }], rowCount: 1 });
  expect((await fetch(plan(), { headers: cookie })).status).toBe(503);
  query.mockResolvedValueOnce({ rows: [ROW, ROW], rowCount: 2 });
  expect((await fetch(plan(), { headers: cookie })).status).toBe(503);
});

it("needs a session before anything, the old write included", async () => {
  expect((await fetch(plan())).status).toBe(401);
  expect((await fetch(plan(), { method: "PUT", headers: { origin: ORIGIN } })).status).toBe(401);
  expect(
    (
      await fetch(plan(), {
        method: "PUT",
        headers: { origin: ORIGIN, "content-type": "text/plain" },
      })
    ).status,
  ).toBe(401);
  expect(query).not.toHaveBeenCalled();
});

it("a work id that is not one is the same 404 as another's work and reaches no database", async () => {
  expect((await fetch(plan("%20x"), { headers: cookie })).status).toBe(404);
  expect((await put(PLAN, plan("%00"))).status).toBe(404);
  expect(query).not.toHaveBeenCalled();
});

// SRV-PLAN-VERZIJA: the version of the plan on /plan-state.
const planState = (id = "izmisljeni-rad") =>
  `http://127.0.0.1:${server.port}/api/v1/works/${id}/plan-state`;
// SRV-ED-ROKOVI: the versioned answer carries the student's own chapter deadlines.
const DUES = [{ nodeId: "1f0e2d3c-4b5a-4968-8776-655443322110", dueOn: "2027-01-15" }];
const VERSIONED_ROW = {
  ...ROW,
  dues: DUES,
  stateVersion: "9007199254740994",
  lastClearedVersion: "3",
};
const VERSIONED = {
  ...STATE,
  dues: DUES,
  stateVersion: "9007199254740994",
  lastClearedVersion: "3",
};

it("reads the plan with both versions as decimal strings, a work never written as 0 and 0", async () => {
  query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
  const none = await fetch(planState(), { headers: cookie });
  expect(none.status).toBe(200);
  expect(none.headers.get("cache-control")).toBe("no-store");
  expect(await none.json()).toEqual({
    question: null,
    purposes: [],
    terms: [],
    updatedAt: null,
    dues: [],
    stateVersion: "0",
    lastClearedVersion: "0",
  });
  query.mockResolvedValueOnce({ rows: [VERSIONED_ROW], rowCount: 1 });
  const kept = await fetch(planState(), { headers: cookie });
  // Past 2^53 the text is passed on exactly; a JSON number would round it.
  expect(await kept.text()).toContain('"stateVersion":"9007199254740994"');
  expect(query.mock.calls[1]![0]).toMatch(/state_version::text AS "stateVersion"/u);
  expect(query.mock.calls[1]![0]).toMatch(/collaboration\.get_work_plan_state\(\$1\)/u);
});

it("reads an emptied plan as no plan with the version it was emptied at", async () => {
  const emptied = {
    question: null,
    purposes: [],
    terms: [],
    updatedAt: null,
    dues: [],
    stateVersion: "5",
    lastClearedVersion: "5",
  };
  query.mockResolvedValueOnce({ rows: [emptied], rowCount: 1 });
  expect(await (await fetch(planState(), { headers: cookie })).json()).toEqual(emptied);
  // The old route reads the same row as no plan.
  query.mockResolvedValueOnce({ rows: [emptied], rowCount: 1 });
  expect(await (await fetch(plan(), { headers: cookie })).json()).toEqual({
    question: null,
    purposes: [],
    terms: [],
    updatedAt: null,
  });
});

it("writes the whole plan at the expected version through the conditional RPC", async () => {
  query.mockResolvedValueOnce({ rows: [VERSIONED_ROW], rowCount: 1 });
  const written = await put({ ...PLAN, expectedStateVersion: "9007199254740993" }, planState());
  expect(written.status).toBe(200);
  expect(written.headers.get("cache-control")).toBe("no-store");
  expect(await written.json()).toEqual(VERSIONED);
  expect(query.mock.calls[0]![0]).toMatch(
    /collaboration\.put_work_plan_dues_v\(\$1, \$2, \$3::jsonb, \$4::jsonb, \$5::jsonb, \$6::bigint\)/u,
  );
  // Without dues the database keeps the deadlines kept: NULL, never [].
  expect(query.mock.calls[0]![1]).toEqual([
    "izmisljeni-rad",
    PLAN.question,
    JSON.stringify(PLAN.purposes),
    JSON.stringify(PLAN.terms),
    null,
    "9007199254740993",
  ]);
});

it("passes the chapter deadlines on when given, and [] removes them", async () => {
  query.mockResolvedValueOnce({ rows: [VERSIONED_ROW], rowCount: 1 });
  const written = await put({ ...PLAN, dues: DUES, expectedStateVersion: "1" }, planState());
  expect(written.status).toBe(200);
  expect(((await written.json()) as { dues: unknown }).dues).toEqual(DUES);
  expect(query.mock.calls[0]![1]![4]).toBe(JSON.stringify(DUES));
  query.mockResolvedValueOnce({ rows: [VERSIONED_ROW], rowCount: 1 });
  expect((await put({ ...PLAN, dues: [], expectedStateVersion: "1" }, planState())).status).toBe(
    200,
  );
  expect(query.mock.calls[1]![1]![4]).toBe("[]");
});

it.each([
  ["a day with a time", [{ nodeId: DUES[0]!.nodeId, dueOn: "2027-01-15T00:00:00.000Z" }]],
  ["a short day", [{ nodeId: DUES[0]!.nodeId, dueOn: "2027-1-5" }]],
  ["a 13th month", [{ nodeId: DUES[0]!.nodeId, dueOn: "2027-13-01" }]],
  ["a year past 2099", [{ nodeId: DUES[0]!.nodeId, dueOn: "2100-01-01" }]],
  ["a malformed block", [{ nodeId: "nije-uuid", dueOn: "2027-01-15" }]],
  ["another key", [{ ...DUES[0]!, note: "x" }]],
  ["not a list", DUES[0]],
  ["201 chapters", Array.from({ length: 201 }, () => DUES[0]!)],
])("refuses chapter deadlines with %s as 422 before the database", async (_n, dues) => {
  const refused = await put({ ...PLAN, dues, expectedStateVersion: "1" }, planState());
  expect(refused.status).toBe(422);
  expect(query).not.toHaveBeenCalled();
});

it("the old write takes no deadlines either: it is closed, 410 after the relation", async () => {
  query.mockResolvedValueOnce({ rows: [ROW], rowCount: 1 });
  expect((await put({ ...PLAN, dues: DUES })).status).toBe(410);
});

it("a write at a version that is no longer the plan's is 409 with no plan in the answer", async () => {
  query.mockRejectedValueOnce(
    Object.assign(new Error("Izmišljeno pitanje rada?"), { code: "ZD409" }),
  );
  const refused = await put({ ...PLAN, expectedStateVersion: "2" }, planState());
  expect(refused.status).toBe(409);
  const text = await refused.text();
  expect((JSON.parse(text) as { code: string }).code).toBe("conflict");
  expect(text).not.toContain("Izmišljen");
  expect(text).not.toContain("stateVersion");
});

it("the old read has no conflict of its own: a ZD409 there is 503, on the closed write too", async () => {
  query.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "ZD409" }));
  expect((await put(PLAN)).status).toBe(503);
  query.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "ZD409" }));
  expect((await fetch(plan(), { headers: cookie })).status).toBe(503);
});

it.each([
  ["missing", undefined],
  ["a JSON number", 3],
  ["with a leading zero", "03"],
  ["negative", "-1"],
  ["with a sign", "+1"],
  ["decimal", "1.0"],
  ["with a space", " 1"],
  ["past 2^63 - 1", "9223372036854775808"],
  ["empty", ""],
  ["null", null],
])("refuses an expected version %s as 422 and never reaches the database", async (_n, value) => {
  const refused = await put({ ...PLAN, expectedStateVersion: value }, planState());
  expect(refused.status).toBe(422);
  expect(((await refused.json()) as { code: string }).code).toBe("invalid_input");
  expect(query).not.toHaveBeenCalled();
});

it("accepts the greatest version and refuses a plan that is not one at any version", async () => {
  query.mockResolvedValueOnce({ rows: [VERSIONED_ROW], rowCount: 1 });
  const top = await put({ ...PLAN, expectedStateVersion: "9223372036854775807" }, planState());
  expect(top.status).toBe(200);
  expect(query.mock.calls[0]![1]![5]).toBe("9223372036854775807");
  const bad = await put({ ...PLAN, question: "", expectedStateVersion: "1" }, planState());
  expect(bad.status).toBe(422);
  expect(query).toHaveBeenCalledTimes(1);
});

it("answers the closed refusals on /plan-state: 401, 404 before 409, 422 and 503", async () => {
  for (const [code, status] of [
    ["ZD401", 401],
    ["ZD403", 404],
    ["ZD422", 422],
    ["XX000", 503],
  ] as const) {
    query.mockRejectedValueOnce(Object.assign(new Error("secret text"), { code }));
    const response = await put({ ...PLAN, expectedStateVersion: "1" }, planState());
    expect(response.status).toBe(status);
    expect(JSON.stringify(await response.json())).not.toContain("secret text");
    query.mockRejectedValueOnce(Object.assign(new Error("secret text"), { code }));
    expect((await fetch(planState(), { headers: cookie })).status).toBe(status);
  }
});

it("a versioned row of an unexpected shape is 503", async () => {
  for (const row of [
    { ...VERSIONED_ROW, stateVersion: 4 },
    { ...VERSIONED_ROW, stateVersion: "04" },
    { ...VERSIONED_ROW, stateVersion: "2", lastClearedVersion: "3" },
    { ...VERSIONED_ROW, lastClearedVersion: null },
    { ...VERSIONED_ROW, updatedAt: null },
    // SRV-ED-ROKOVI: deadlines missing, malformed, or on a plan emptied since.
    { ...VERSIONED_ROW, dues: undefined },
    { ...VERSIONED_ROW, dues: [{ nodeId: DUES[0]!.nodeId, dueOn: "15. 1. 2027." }] },
    { ...VERSIONED_ROW, dues: [{ nodeId: 7, dueOn: "2027-01-15" }] },
    {
      ...VERSIONED_ROW,
      question: null,
      purposes: [],
      terms: [],
      updatedAt: null,
    },
  ]) {
    query.mockResolvedValueOnce({ rows: [row], rowCount: 1 });
    expect((await fetch(planState(), { headers: cookie })).status).toBe(503);
  }
});

it("/plan-state needs a session and a work id, before any database", async () => {
  expect((await fetch(planState())).status).toBe(401);
  expect((await fetch(planState(), { method: "PUT", headers: { origin: ORIGIN } })).status).toBe(
    401,
  );
  expect((await fetch(planState("%20x"), { headers: cookie })).status).toBe(404);
  expect((await put({ ...PLAN, expectedStateVersion: "0" }, planState("%00"))).status).toBe(404);
  expect(
    (
      await put({ ...PLAN, expectedStateVersion: "0" }, planState(), {
        "content-type": "text/plain",
      })
    ).status,
  ).toBe(415);
  expect((await put("{", planState())).status).toBe(400);
  expect(query).not.toHaveBeenCalled();
});
