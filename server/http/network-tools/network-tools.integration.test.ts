import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

import type { ActorTransaction, HealthReport, WithActor } from "../../database/index.ts";
import { createActionRecorder } from "../../log/index.ts";
import { deviceLabel } from "../../session/index.ts";

import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { createNetworkToolsRoutesFor } from "./index.ts";

// MI-ALATI-SRV: the network engineer's tools over a fake database that answers
// by the function a statement calls, a fake health and a fake cache. All ids
// and times are invented.
const LIST = "/api/v1/network-tools";
const run = (tool: string) => `/api/v1/network-tools/${tool}/runs`;
const TOKEN = "N".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const ORIGIN = "https://ductura.example.invalid";
const ENGINEER = "acc00000-0000-4000-8000-0000000000e1";
const FAK_A = "0e1f2a3b-4c5d-4e6f-8a7b-9c0d1e2f3a01";
const RUN_ID = "7a110000-0000-4000-8000-000000000001";
const STARTED = new Date("2026-12-10T09:00:00.000Z");
const FINISHED = new Date("2026-12-10T09:00:00.040Z");
const NOW = new Date("2026-12-10T09:00:01.000Z");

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
const ALL_OK: HealthReport = { main: "ok", logs: "ok", legal: "ok" };
const health = vi.fn<() => Promise<HealthReport>>();
const clear = vi.fn<() => number>();
const log = vi.fn(async (_record: unknown) => ({ ok: true }) as never);
// KONZ-ZAPIS-SRV: the real check of the action record over a fake store.
const appended: unknown[] = [];
const recordAction = createActionRecorder({ store: { append: (row) => appended.push(row) } });
const REQUEST_ID = expect.stringMatching(
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u,
);
let server: Running;

const coded = (code: string) => Object.assign(new Error(code), { code });
const called = (fn: string) => statements.filter((s) => s.text.includes(fn));

const storedRun = (n: number, finished: boolean) => ({
  runId: `7a110000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  actorId: ENGINEER,
  tool: n % 2 === 0 ? "cache_clear" : "connection_check",
  startedAt: new Date(Date.UTC(2026, 11, 10, 8, 0, n)),
  finishedAt: finished ? new Date(Date.UTC(2026, 11, 10, 8, 0, n, 5)) : null,
  outcome: finished ? "completed" : null,
  resultCount: finished ? n : null,
});

/**
 * The engineer's database: every call passes; `refuse` makes one function
 * throw (`runs` the caller's role too, as both ask who may). `actorRole` is
 * the role of a start, `callerRole` the role the list reads (OP-PRAVA-ALATI).
 */
function database(
  refuse: Partial<Record<"runs" | "begin" | "finish", Error>> = {},
  actorRole = "network_engineer",
  callerRole = actorRole,
) {
  answer.mockImplementation((text, values) => {
    if (text.includes("app.network_tool_caller(")) {
      if (refuse.runs !== undefined) return refuse.runs;
      return [{ actorRole: callerRole }];
    }
    if (text.includes("app.network_tool_runs(")) {
      if (refuse.runs !== undefined) return refuse.runs;
      return values?.[0] === 101 ? [storedRun(1, true), storedRun(2, false)] : [];
    }
    if (text.includes("app.network_tool_begin(")) {
      if (refuse.begin !== undefined) return refuse.begin;
      return [
        { runId: RUN_ID, startedAt: STARTED, actorId: ENGINEER, institutionId: FAK_A, actorRole },
      ];
    }
    if (text.includes("app.network_tool_finish(")) {
      if (refuse.finish !== undefined) return refuse.finish;
      return [{ finishedAt: FINISHED }];
    }
    return new Error(`unexpected statement: ${text}`);
  });
}

beforeAll(async () => {
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: createNetworkToolsRoutesFor(
      { withActor },
      {
        health,
        caches: [{ cache: "session_idle_limits", clear }],
        log,
        record: recordAction,
        now: () => NOW,
        checkDeadlineMs: 50,
      },
    ),
  });
});
afterAll(async () => {
  await server.close();
});
beforeEach(() => {
  answer.mockReset();
  health.mockReset();
  health.mockResolvedValue(ALL_OK);
  clear.mockReset();
  clear.mockReturnValue(7);
  log.mockClear();
  appended.length = 0;
  statements.length = 0;
});

function get(path: string, headers: Record<string, string> = { cookie: COOKIE }) {
  return fetch(`http://127.0.0.1:${server.port}${path}`, { headers });
}

function post(path: string, body: unknown = { confirm: true }, cookie = COOKIE) {
  return fetch(`http://127.0.0.1:${server.port}${path}`, {
    method: "POST",
    headers: {
      ...(cookie === "" ? {} : { cookie }),
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

const problem = async (response: Response) =>
  [response.status, ((await response.json()) as { code: string }).code] as const;

it("lists the catalogue and the institution's runs, ids only", async () => {
  database();
  const response = await get(LIST);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({
    // OP-PRAVA-ALATI: the engineer may run the diagnostic only.
    tools: [
      { tool: "connection_check", kind: "diagnostic", available: true, allowed: true },
      { tool: "cache_clear", kind: "repair", available: true, allowed: false },
      { tool: "stuck_job_restart", kind: "repair", available: false, allowed: false },
    ],
    runs: [
      {
        runId: "7a110000-0000-4000-8000-000000000001",
        tool: "connection_check",
        actorId: ENGINEER,
        startedAt: "2026-12-10T08:00:01.000Z",
        finishedAt: "2026-12-10T08:00:01.005Z",
        outcome: "completed",
        resultCount: 1,
      },
      {
        runId: "7a110000-0000-4000-8000-000000000002",
        tool: "cache_clear",
        actorId: ENGINEER,
        startedAt: "2026-12-10T08:00:02.000Z",
        finishedAt: null,
        outcome: null,
        resultCount: null,
      },
    ],
    truncated: false,
  });
  expect(called("app.network_tool_runs(").map((s) => s.values)).toEqual([[101]]);
});

it("lists every tool as allowed for the administrator (OP-PRAVA-ALATI)", async () => {
  database({}, "institution_admin");
  const response = await get(LIST);
  expect(response.status).toBe(200);
  expect(((await response.json()) as { tools: unknown }).tools).toEqual([
    { tool: "connection_check", kind: "diagnostic", available: true, allowed: true },
    { tool: "cache_clear", kind: "repair", available: true, allowed: true },
    { tool: "stuck_job_restart", kind: "repair", available: false, allowed: true },
  ]);
});

it("answers 503 for a list whose caller role is outside the class", async () => {
  database({}, "network_engineer", "teacher");
  expect(await problem(await get(LIST))).toEqual([503, "unavailable"]);
});

it("refuses the list without a session, across sites, with a query, for a non-engineer and on a bad row", async () => {
  expect(await problem(await get(LIST, {}))).toEqual([401, "unauthorized"]);
  expect(
    await problem(await get(LIST, { cookie: COOKIE, "sec-fetch-site": "cross-site" })),
  ).toEqual([403, "forbidden"]);
  expect(await problem(await get(`${LIST}?tool=cache_clear`))).toEqual([422, "invalid_input"]);
  expect(statements).toEqual([]);
  database({ runs: coded("ZD403") });
  expect(await problem(await get(LIST))).toEqual([403, "forbidden"]);
  database({ runs: coded("ZD401") });
  expect(await problem(await get(LIST))).toEqual([401, "unauthorized"]);
  answer.mockReturnValue([{ ...storedRun(1, true), tool: "drop_everything" }]);
  expect(await problem(await get(LIST))).toEqual([503, "unavailable"]);
});

it("runs a connection check: recorded before the check, finished with the unreachable count, logged", async () => {
  database();
  health.mockResolvedValue({ main: "ok", logs: "nedostupno", legal: "nije_konfigurirano" });
  const response = await post(run("connection_check"));
  expect(response.status).toBe(200);
  const body = (await response.json()) as { result: { latencyMs: number } };
  expect(body).toEqual({
    run: {
      runId: RUN_ID,
      tool: "connection_check",
      actorId: ENGINEER,
      startedAt: "2026-12-10T09:00:00.000Z",
      finishedAt: "2026-12-10T09:00:00.040Z",
      outcome: "completed",
      resultCount: 1,
    },
    result: {
      tool: "connection_check",
      checks: [
        { component: "main_database", state: "ok" },
        { component: "logs_database", state: "unreachable" },
        { component: "legal_database", state: "not_configured" },
      ],
      latencyMs: body.result.latencyMs,
    },
  });
  // Then the session's activity, as every accepted change.
  expect(statements.flatMap((s) => s.text.match(/app\.network_tool_[a-z]+/u)?.[0] ?? [])).toEqual([
    "app.network_tool_caller",
    "app.network_tool_runs",
    "app.network_tool_begin",
    "app.network_tool_finish",
  ]);
  expect(called("app.network_tool_begin(")[0]!.values).toEqual(["connection_check"]);
  expect(called("app.network_tool_finish(")[0]!.values).toEqual([RUN_ID, "completed", 1]);
  expect(clear).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(1));
  expect(log.mock.calls[0]![0]).toMatchObject({
    time: NOW.toISOString(),
    event: "operator.network_tool_run",
    accountKind: "network_engineer",
    fields: {
      tool: "connection_check",
      outcome: "completed",
      institutionId: FAK_A,
      userId: ENGINEER,
      runId: RUN_ID,
      resultCount: 1,
    },
  });
  expect(appended).toEqual([
    {
      actorKind: "account",
      actorId: ENGINEER,
      actorRole: "network_engineer",
      systemJob: null,
      action: "network_tool_run",
      subjectKind: "network_tool_run",
      subjectId: RUN_ID,
      requestId: REQUEST_ID,
      sessionId: null,
      // KONZ-UREDJAJ-SRV: the device of the presented session, issued by the server.
      deviceLabel: deviceLabel(TOKEN),
    },
  ]);
});

it("counts a check that hangs or throws as unreachable everywhere, never waiting past the deadline", async () => {
  database();
  health.mockReturnValue(new Promise(() => undefined));
  const hung = (await (await post(run("connection_check"))).json()) as {
    result: { checks: { state: string }[] };
  };
  expect(hung.result.checks.map((c) => c.state)).toEqual([
    "unreachable",
    "unreachable",
    "unreachable",
  ]);
  health.mockRejectedValue(new Error("pool closed"));
  const thrown = await post(run("connection_check"));
  expect(thrown.status).toBe(200);
  expect(called("app.network_tool_finish(").map((s) => s.values)).toEqual([
    [RUN_ID, "completed", 3],
    [RUN_ID, "completed", 3],
  ]);
});

it("clears the caches only after the run is recorded and gives the entries emptied", async () => {
  database({}, "institution_admin");
  clear.mockImplementation(() => {
    expect(called("app.network_tool_begin(")).toHaveLength(1);
    expect(called("app.network_tool_finish(")).toHaveLength(0);
    return 7;
  });
  const response = await post(run("cache_clear"));
  expect(response.status).toBe(200);
  expect(((await response.json()) as { result: unknown }).result).toEqual({
    tool: "cache_clear",
    cleared: [{ cache: "session_idle_limits", entries: 7 }],
  });
  expect(clear).toHaveBeenCalledTimes(1);
  expect(called("app.network_tool_finish(")[0]!.values).toEqual([RUN_ID, "completed", 7]);
  expect(health).not.toHaveBeenCalled();
});

it("runs nothing for a non-engineer, without a session or past the limit", async () => {
  database({ runs: coded("ZD403") });
  expect(await problem(await post(run("cache_clear")))).toEqual([403, "forbidden"]);
  // A non-engineer learns nothing about the catalogue either.
  expect(await problem(await post(run("stuck_job_restart")))).toEqual([403, "forbidden"]);
  expect(await problem(await post(run("no_such_tool")))).toEqual([403, "forbidden"]);
  expect(await problem(await post(run("cache_clear"), { confirm: true }, ""))).toEqual([
    401,
    "unauthorized",
  ]);
  database({ begin: coded("ZD429") });
  expect(await problem(await post(run("connection_check")))).toEqual([429, "too_many_attempts"]);
  database({ begin: coded("ZD403") });
  expect(await problem(await post(run("connection_check")))).toEqual([403, "forbidden"]);
  // OP-PRAVA-ALATI: the database refuses a repair of its own as well.
  database({ begin: coded("ZD403") }, "institution_admin");
  expect(await problem(await post(run("cache_clear")))).toEqual([403, "forbidden"]);
  expect(clear).not.toHaveBeenCalled();
  expect(health).not.toHaveBeenCalled();
  expect(called("app.network_tool_finish(")).toEqual([]);
});

it("refuses the engineer every repair (403) before the trail, recording and clearing nothing (OP-PRAVA-ALATI)", async () => {
  database();
  expect(await problem(await post(run("cache_clear")))).toEqual([403, "forbidden"]);
  // A repair the server cannot run yet is the engineer's 403 too, not 409.
  expect(await problem(await post(run("stuck_job_restart")))).toEqual([403, "forbidden"]);
  // An unknown tool stays 404.
  expect(await problem(await post(run("drop_everything")))).toEqual([404, "not_found"]);
  expect(called("app.network_tool_begin(")).toEqual([]);
  expect(called("app.network_tool_finish(")).toEqual([]);
  expect(clear).not.toHaveBeenCalled();
  expect(appended).toEqual([]);
  expect(log).not.toHaveBeenCalled();
});

it("refuses an unknown tool (404), one the server cannot run (409) and a body without the confirmation (422)", async () => {
  database({}, "institution_admin");
  expect(await problem(await post(run("drop_everything")))).toEqual([404, "not_found"]);
  expect(await problem(await post(run("stuck_job_restart")))).toEqual([409, "conflict"]);
  expect(called("app.network_tool_begin(")).toEqual([]);
  statements.length = 0;
  for (const body of [
    { confirm: false },
    {},
    { confirm: true, force: true },
    { confirm: "true" },
  ]) {
    expect(await problem(await post(run("cache_clear"), body))).toEqual([422, "invalid_input"]);
  }
  expect(statements).toEqual([]);
  expect(clear).not.toHaveBeenCalled();
});

it("records a tool that throws as failed and answers 503; a trail that cannot finish is 503", async () => {
  database({}, "institution_admin");
  clear.mockImplementation(() => {
    throw new Error("cache broken");
  });
  expect(await problem(await post(run("cache_clear")))).toEqual([503, "unavailable"]);
  expect(called("app.network_tool_finish(")[0]!.values).toEqual([RUN_ID, "failed", null]);
  statements.length = 0;
  database({ finish: coded("ZD404") }, "institution_admin");
  clear.mockReturnValue(1);
  expect(await problem(await post(run("cache_clear")))).toEqual([503, "unavailable"]);
  expect(log).not.toHaveBeenCalled();
  expect(appended).toEqual([]);
});

it("runs a tool for the institution's administrator as well, and logs that role (DOPUNA c.7569305021)", async () => {
  database({}, "institution_admin");
  const response = await post(run("cache_clear"));
  expect(response.status).toBe(200);
  await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(1));
  expect(log.mock.calls[0]![0]).toMatchObject({
    event: "operator.network_tool_run",
    accountKind: "institution_admin",
    fields: { tool: "cache_clear", outcome: "completed", resultCount: 7 },
  });
  expect(appended).toMatchObject([{ actorRole: "institution_admin", action: "network_tool_run" }]);
});

it("answers 503 for a start whose role is outside the class, and runs nothing", async () => {
  database({}, "teacher", "institution_admin");
  expect(await problem(await post(run("cache_clear")))).toEqual([503, "unavailable"]);
  expect(clear).not.toHaveBeenCalled();
});
