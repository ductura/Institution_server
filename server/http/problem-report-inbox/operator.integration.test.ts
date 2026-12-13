import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

import type { ActorTransaction, WithActor } from "../../database/index.ts";

import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { createOperatorProblemReportRoutesFor } from "./index.ts";

// NF-O-PRIJAVE-SRV. Step 8 is the real one: `server` lists every account as an
// operator with a confirmed second factor, `closed` has no operator list. The
// database is a fake that answers by the function a statement calls; `coded`
// makes it refuse as the database would. All ids, times and texts are invented.
const INBOX = "/api/v1/ops/problem-reports";
const UPDATES = "/api/v1/ops/problem-reports/updates";
const ESCALATIONS = "/api/v1/problem-reports/escalations";
const MINE = "/api/v1/me/problem-reports";
const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "P".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const OPERATOR = "acc00000-0000-4000-8000-0000000000f1";
const FAK_A = "0e1f2a3b-4c5d-4e6f-8a7b-9c0d1e2f3a01";
const FAK_B = "0e1f2a3b-4c5d-4e6f-8a7b-9c0d1e2f3a02";
const REFERENCE = "PR-0A1B2C3D4E";
const AT = new Date("2026-12-10T09:00:00.000Z");
const LATER = new Date("2026-12-10T09:30:00.000Z");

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

const inboxRow = (over: Record<string, unknown> = {}) => ({
  reference: REFERENCE,
  institutionId: FAK_A,
  category: "technical",
  escalatedAt: null,
  route: "/rad/[assignmentId]/predaja",
  appVersion: "1.4.0",
  browserFamily: "firefox",
  browserMajor: 128,
  syncState: "ERROR",
  apiVersion: "1.333.0",
  createdAt: AT,
  state: "open",
  assigneeId: null,
  stateChangedAt: null,
  ...over,
});

type Fn = "list" | "update" | "escalate" | "mine";

/** Every call passes; `refuse` makes one function throw or answer something else. */
function database(refuse: Partial<Record<Fn, unknown>> = {}) {
  answer.mockImplementation((text, values) => {
    if (text.includes("app.operator_problem_reports(")) {
      return (
        refuse.list ?? [
          inboxRow(),
          inboxRow({
            reference: "PR-1F2E3D4C5B",
            institutionId: FAK_B,
            category: "account",
            escalatedAt: LATER,
            route: null,
            syncState: null,
            apiVersion: null,
            browserMajor: null,
            state: "in_progress",
            assigneeId: OPERATOR,
            stateChangedAt: LATER,
          }),
        ]
      );
    }
    if (text.includes("app.operator_problem_report_update(")) {
      const [reference, state, assigneeId] = values ?? [];
      return (
        refuse.update ?? [
          {
            reference,
            institutionId: FAK_A,
            state,
            assigneeId,
            stateChangedAt: LATER,
            changed: true,
          },
        ]
      );
    }
    if (text.includes("app.escalate_problem_report(")) {
      return refuse.escalate ?? [{ reference: values?.[0], escalatedAt: LATER, changed: true }];
    }
    if (text.includes("app.my_problem_reports(")) {
      return (
        refuse.mine ?? [
          {
            reference: REFERENCE,
            category: "technical",
            createdAt: AT,
            status: "received",
            statusChangedAt: null,
            escalated: false,
            operatorState: "resolved",
            operatorStateChangedAt: LATER,
          },
          {
            reference: "PR-2A2A2A2A2A",
            category: "course",
            createdAt: AT,
            status: "resolved",
            statusChangedAt: LATER,
            escalated: false,
            operatorState: null,
            operatorStateChangedAt: null,
          },
        ]
      );
    }
    // The session's activity after a change: not this test's subject.
    return new Error(`unexpected statement: ${text}`);
  });
}

async function start(layers: Parameters<typeof createLayers>[0]): Promise<Running> {
  return startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers(layers),
    databases: createDatabases(),
    routes: createOperatorProblemReportRoutesFor({ withActor }),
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

function get(path: string, headers: Record<string, string> = { cookie: COOKIE }, at = server) {
  return fetch(`http://127.0.0.1:${at.port}${path}`, { headers });
}

function post(path: string, body: unknown, at = server, cookie = COOKIE) {
  return fetch(`http://127.0.0.1:${at.port}${path}`, {
    method: "POST",
    headers: {
      ...(cookie === "" ? {} : { cookie }),
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const problem = async (response: Response) => ({
  status: response.status,
  code: ((await response.json()) as { code: string }).code,
});

it("lists the operator's inbox across institutions, without description or reporter (200)", async () => {
  database();
  const response = await get(INBOX);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const body = (await response.json()) as {
    reports: Record<string, unknown>[];
    truncated: boolean;
  };
  expect(body.truncated).toBe(false);
  expect(body.reports.map((r) => r.institutionId)).toEqual([FAK_A, FAK_B]);
  expect(body.reports[0]).toEqual({
    reference: REFERENCE,
    institutionId: FAK_A,
    category: "technical",
    escalatedAt: null,
    route: "/rad/[assignmentId]/predaja",
    appVersion: "1.4.0",
    browser: { family: "firefox", major: 128 },
    syncState: "ERROR",
    apiVersion: "1.333.0",
    createdAt: "2026-12-10T09:00:00.000Z",
    state: "open",
    assigneeId: null,
    stateChangedAt: null,
  });
  for (const report of body.reports) {
    expect(Object.keys(report)).not.toContain("description");
    expect(Object.keys(report)).not.toContain("reporterRole");
  }
  // One more than a page, so the store knows whether more exist.
  expect(called("app.operator_problem_reports(").map((s) => s.values)).toEqual([[1001]]);
});

it("says truncated when the database has more than a page", async () => {
  database({ list: Array.from({ length: 1001 }, () => inboxRow()) });
  const body = (await (await get(INBOX)).json()) as { reports: unknown[]; truncated: boolean };
  expect(body.reports).toHaveLength(1000);
  expect(body.truncated).toBe(true);
});

it("refuses the inbox without a session (401), to a non-operator (403) and with a query (422)", async () => {
  database();
  expect(await problem(await get(INBOX, {}))).toEqual({ status: 401, code: "unauthenticated" });
  // No operator list: step 8 refuses before the route.
  expect((await get(INBOX, { cookie: COOKIE }, closed)).status).toBe(403);
  database({ list: coded("ZD403") });
  expect(await problem(await get(INBOX))).toEqual({ status: 403, code: "forbidden" });
  database();
  expect(await problem(await get(`${INBOX}?institutionId=${FAK_A}`))).toEqual({
    status: 422,
    code: "invalid_input",
  });
  expect(
    await problem(await get(INBOX, { cookie: COOKIE, "sec-fetch-site": "cross-site" })),
  ).toEqual({
    status: 403,
    code: "forbidden",
  });
});

it("answers 503 for a row outside its class or an unknown fault, never a partial list", async () => {
  database({ list: [inboxRow(), inboxRow({ category: "account", escalatedAt: null })] });
  expect(await problem(await get(INBOX))).toEqual({ status: 503, code: "unavailable" });
  database({ list: [inboxRow({ description: undefined, state: "closed" })] });
  expect(await problem(await get(INBOX))).toEqual({ status: 503, code: "unavailable" });
  database({ list: coded("XX000") });
  expect(await problem(await get(INBOX))).toEqual({ status: 503, code: "unavailable" });
});

it("sets the state and the assignment of a report (200)", async () => {
  database();
  const response = await post(UPDATES, {
    reference: REFERENCE,
    state: "in_progress",
    assigneeId: OPERATOR,
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    reference: REFERENCE,
    institutionId: FAK_A,
    state: "in_progress",
    assigneeId: OPERATOR,
    stateChangedAt: "2026-12-10T09:30:00.000Z",
    changed: true,
  });
  expect(called("app.operator_problem_report_update(").map((s) => s.values)).toEqual([
    [REFERENCE, "in_progress", OPERATOR],
  ]);
});

it("refuses a malformed update before the database (422)", async () => {
  database();
  for (const body of [
    { reference: REFERENCE, state: "closed", assigneeId: null },
    { reference: "PR-short", state: "open", assigneeId: null },
    { reference: REFERENCE, state: "open" },
    { reference: REFERENCE, state: "open", assigneeId: "Lea" },
    { reference: REFERENCE, state: "open", assigneeId: null, note: "x" },
  ]) {
    expect(await problem(await post(UPDATES, body))).toEqual({
      status: 422,
      code: "invalid_input",
    });
  }
  expect(called("app.operator_problem_report_update(")).toEqual([]);
});

it("maps the database's refusals of an update: 401, 403, 404, 422", async () => {
  const body = { reference: REFERENCE, state: "resolved", assigneeId: null };
  expect(await problem(await post(UPDATES, body, server, ""))).toEqual({
    status: 401,
    code: "unauthenticated",
  });
  for (const [code, status, wire] of [
    ["ZD403", 403, "forbidden"],
    ["ZD404", 404, "not_found"],
    // An assignee that is no operator in force.
    ["ZD422", 422, "invalid_input"],
    ["ZD401", 401, "unauthenticated"],
    ["XX000", 503, "unavailable"],
  ] as const) {
    database({ update: coded(code) });
    expect(await problem(await post(UPDATES, body))).toEqual({ status, code: wire });
  }
  // An answer of the database that does not match the request is a fault.
  database({
    update: [
      {
        reference: REFERENCE,
        institutionId: FAK_A,
        state: "open",
        assigneeId: null,
        stateChangedAt: LATER,
        changed: true,
      },
    ],
  });
  expect(await problem(await post(UPDATES, body))).toEqual({ status: 503, code: "unavailable" });
});

it("passes a report of the own institution on to the operator (200), once", async () => {
  database();
  const response = await post(ESCALATIONS, { reference: REFERENCE });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    reference: REFERENCE,
    escalatedAt: "2026-12-10T09:30:00.000Z",
    changed: true,
  });
  database({ escalate: [{ reference: REFERENCE, escalatedAt: AT, changed: false }] });
  expect(await (await post(ESCALATIONS, { reference: REFERENCE })).json()).toMatchObject({
    changed: false,
  });
});

it("refuses an escalation: 401, 403, 404, 422", async () => {
  database();
  expect(await problem(await post(ESCALATIONS, { reference: REFERENCE }, server, ""))).toEqual({
    status: 401,
    code: "unauthorized",
  });
  expect(await problem(await post(ESCALATIONS, { reference: "pr-0a1b2c3d4e" }))).toEqual({
    status: 422,
    code: "invalid_input",
  });
  expect(
    await problem(await post(ESCALATIONS, { reference: REFERENCE, institutionId: FAK_B })),
  ).toEqual({
    status: 422,
    code: "invalid_input",
  });
  expect(called("app.escalate_problem_report(")).toEqual([]);
  for (const [code, status, wire] of [
    // Not a confirmed administrator.
    ["ZD403", 403, "forbidden"],
    // Another institution's report, or one only a course team reads.
    ["ZD404", 404, "not_found"],
    ["ZD401", 401, "unauthorized"],
  ] as const) {
    database({ escalate: coded(code) });
    expect(await problem(await post(ESCALATIONS, { reference: REFERENCE }))).toEqual({
      status,
      code: wire,
    });
  }
});

it("lists the caller's own reports with both states, never the assignee (200)", async () => {
  database();
  const response = await get(MINE);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({
    reports: [
      {
        reference: REFERENCE,
        category: "technical",
        createdAt: "2026-12-10T09:00:00.000Z",
        status: "received",
        statusChangedAt: null,
        escalated: false,
        operatorState: "resolved",
        operatorStateChangedAt: "2026-12-10T09:30:00.000Z",
      },
      {
        reference: "PR-2A2A2A2A2A",
        category: "course",
        createdAt: "2026-12-10T09:00:00.000Z",
        status: "resolved",
        statusChangedAt: "2026-12-10T09:30:00.000Z",
        escalated: false,
        operatorState: null,
        operatorStateChangedAt: null,
      },
    ],
    truncated: false,
  });
  expect(called("app.my_problem_reports(").map((s) => s.values)).toEqual([[501]]);
});

it("refuses the own reports without a session (401), cross-site (403), with a query (422)", async () => {
  database();
  expect(await problem(await get(MINE, {}))).toEqual({ status: 401, code: "unauthorized" });
  expect(await problem(await get(MINE, { cookie: COOKIE, "sec-fetch-site": "same-site" }))).toEqual(
    {
      status: 403,
      code: "forbidden",
    },
  );
  expect(await problem(await get(`${MINE}?all=1`))).toEqual({ status: 422, code: "invalid_input" });
  // An escalated report without the operator's state is outside its class.
  database({
    mine: [
      {
        reference: REFERENCE,
        category: "account",
        createdAt: AT,
        status: "received",
        statusChangedAt: null,
        escalated: true,
        operatorState: null,
        operatorStateChangedAt: null,
      },
    ],
  });
  expect(await problem(await get(MINE))).toEqual({ status: 503, code: "unavailable" });
  database({ mine: coded("ZD401") });
  expect(await problem(await get(MINE))).toEqual({ status: 401, code: "unauthorized" });
});
