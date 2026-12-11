import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { APP_STATE_CACHE_MS } from "../../contracts/index.ts";
import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { createActionRecorder } from "../../log/index.ts";
import { deviceLabel } from "../../session/index.ts";

import {
  createDatabases,
  createLayers,
  createOperatorTrail,
  startServer,
  type Running,
} from "../index.ts";
import { createAppStateRoutesFor } from "./index.ts";

// SRV-STANJE-APP. Step 8 is the real one: `server` lists every account as an
// operator with a confirmed second factor, `closed` has no operator list, so
// there every account is a non-operator. The database is a fake that answers
// by the function a statement calls; all ids, times and texts are invented.
const PUBLIC = "/api/v1/app-state";
const OPS = "/api/v1/ops/app-state";
const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "T".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const OPERATOR = "acc00000-0000-4000-8000-0000000000ff";
const FAK_A = "0e1f2a3b-4c5d-4e6f-8a7b-9c0d1e2f3a01";
const AT = new Date("2026-12-10T16:30:00.000Z");

type Statement = { token: string | null | undefined; text: string; values: unknown[] | undefined };
const statements: Statement[] = [];
const answer = vi.fn<(text: string, values: unknown[] | undefined) => unknown>();
const withActor: WithActor = (token, run) =>
  run({
    query: async (text: string, values?: unknown[]) => {
      statements.push({ token, text, values });
      const result = answer(text, values);
      if (result instanceof Error) throw result;
      return { rows: result } as never;
    },
  } as ActorTransaction);
const log = vi.fn(async (_record: unknown) => ({ ok: true }) as never);
// SIG-OPERATER-TRAG: the real trail over the fake log; the session is the operator's.
const trail = createOperatorTrail({
  actors: {
    currentActor: async () => ({ userId: OPERATOR, institutionId: FAK_A }),
    currentActorWithInstitution: () => Promise.reject(new Error("not read")),
  } as never,
  write: log,
  now: () => AT,
});
/** The admin.action records of the trail, as the log got them. */
const records = () =>
  log.mock.calls.map(([record]) => {
    const { event, accountKind, fields } = record as {
      event: string;
      accountKind: string;
      fields: Record<string, unknown>;
    };
    return { event, accountKind, fields };
  });
const failed = {
  event: "admin.action",
  accountKind: "operator",
  fields: { action: "change_app_state", outcome: "failed", institutionId: FAK_A, userId: OPERATOR },
};
// KONZ-ZAPIS-SRV: the real check of the action record over a fake store.
const appended: unknown[] = [];
const recordAction = createActionRecorder({ store: { append: (row) => appended.push(row) } });
const REQUEST_ID = expect.stringMatching(
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u,
);
let clock = 0;
let server: Running;
let closed: Running;

const coded = (code: string) => Object.assign(new Error(code), { code });
const RUNNING = { state: "running", message: null, changedAt: null };
const row = (changeId: string, state: string, reason: string, message: string | null) => ({
  changeId,
  state,
  message,
  reason,
  changedAt: AT,
  actorId: OPERATOR,
  actorInstitutionId: FAK_A,
});

/** The fake database: the public state, the log, and what a switch answers. */
function database(state: unknown, log: unknown[], switched: (values: unknown[]) => unknown) {
  answer.mockImplementation((text, values) => {
    if (text.includes("app.set_app_state(")) return switched(values ?? []);
    if (text.includes("app.app_state_changes()")) return log;
    if (text.includes("app.app_state()")) return state instanceof Error ? state : [state];
    return new Error(`unexpected statement: ${text}`);
  });
}
const echo = (values: unknown[]) => [
  row("7", String(values[0]), String(values[1]), values[2] as string | null),
];

async function start(layers: Parameters<typeof createLayers>[0]): Promise<Running> {
  return startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers(layers),
    databases: createDatabases(),
    routes: createAppStateRoutesFor(
      { withActor },
      { trail, record: recordAction, monotonic: () => clock },
    ),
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
  statements.length = 0;
  answer.mockReset();
  log.mockClear();
  appended.length = 0;
  // Every test starts past the cache of the one before.
  clock += APP_STATE_CACHE_MS * 10;
});

const url = (running: Running, path: string) => `http://127.0.0.1:${running.port}${path}`;
const get = (running: Running, path: string, cookie = true) =>
  fetch(url(running, path), { headers: cookie ? { cookie: COOKIE } : {} });
const put = (running: Running, body: string, headers: Record<string, string> = {}) =>
  fetch(url(running, OPS), {
    method: "PUT",
    headers: {
      cookie: COOKIE,
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
      ...headers,
    },
    body,
  });
const switches = () => statements.filter((s) => s.text.includes("app.set_app_state("));

it("anyone reads the state without a session: running before any switch", async () => {
  database(RUNNING, [], echo);
  const response = await get(server, PUBLIC, false);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual(RUNNING);
  // An anonymous read: no token reaches the database.
  expect(statements.map((s) => s.token)).toEqual([null]);
});

it("the public read is the same behind the closed pipeline: no operator needed", async () => {
  database({ state: "stopped", message: "Vraćamo se u 18:00.", changedAt: AT }, [], echo);
  const response = await get(closed, PUBLIC, false);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    state: "stopped",
    message: "Vraćamo se u 18:00.",
    changedAt: AT.toISOString(),
  });
});

it("one read answers every caller for the cache time, then the database is asked again", async () => {
  database(RUNNING, [], echo);
  await get(server, PUBLIC, false);
  clock += APP_STATE_CACHE_MS - 1;
  await get(server, PUBLIC, false);
  expect(statements).toHaveLength(1);
  clock += 1;
  await get(server, PUBLIC, false);
  expect(statements).toHaveLength(2);
});

it("a failed read is 503 and not kept; a malformed row is 503", async () => {
  database(new Error("database down"), [], echo);
  expect((await get(server, PUBLIC, false)).status).toBe(503);
  database(RUNNING, [], echo);
  expect((await get(server, PUBLIC, false)).status).toBe(200);
  clock += APP_STATE_CACHE_MS;
  database({ state: "paused", message: null, changedAt: AT }, [], echo);
  expect((await get(server, PUBLIC, false)).status).toBe(503);
  clock += APP_STATE_CACHE_MS;
  // A message before any switch cannot be: the row is refused, never shown.
  database({ state: "running", message: "x", changedAt: null }, [], echo);
  expect((await get(server, PUBLIC, false)).status).toBe(503);
});

it("a query parameter is 422 and reads nothing", async () => {
  database(RUNNING, [], echo);
  const response = await get(server, `${PUBLIC}?state=stopped`, false);
  expect(response.status).toBe(422);
  expect(statements).toEqual([]);
});

it("a non-operator is 403: by step 8, and by the database behind it", async () => {
  database(RUNNING, [], echo);
  // No operator list: step 8 refuses before the route, nothing reaches the database.
  expect((await get(closed, OPS)).status).toBe(403);
  const refused = await put(closed, JSON.stringify({ state: "stopped", reason: "Nadogradnja." }));
  expect(refused.status).toBe(403);
  expect(statements).toEqual([]);
  // Listed by step 8, but not by the database (identity.platform_operator).
  answer.mockImplementation(() => coded("ZD403"));
  expect((await get(server, OPS)).status).toBe(403);
  const forbidden = await put(server, JSON.stringify({ state: "stopped", reason: "Nadogradnja." }));
  expect(forbidden.status).toBe(403);
  expect(await forbidden.json()).toMatchObject({ code: "forbidden" });
  // Only the switch that reached the database leaves a record: it failed.
  await vi.waitFor(() => expect(records()).toEqual([failed]));
});

it("without a session the operator routes are 401", async () => {
  expect((await get(server, OPS, false)).status).toBe(401);
  const response = await fetch(url(server, OPS), {
    method: "PUT",
    headers: {
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    },
    body: JSON.stringify({ state: "stopped", reason: "Nadogradnja." }),
  });
  expect(response.status).toBe(401);
  // A session the database does not know.
  answer.mockImplementation(() => coded("ZD401"));
  const unknown = await put(server, JSON.stringify({ state: "stopped", reason: "Nadogradnja." }));
  expect(unknown.status).toBe(401);
  expect(await unknown.json()).toMatchObject({ code: "unauthenticated" });
});

it("the operator reads the log, newest first, with the reason and who", async () => {
  database(
    { state: "stopped", message: null, changedAt: AT },
    [row("2", "stopped", "Planirana nadogradnja.", null), row("1", "running", "Pilot.", null)],
    echo,
  );
  const response = await get(server, OPS);
  expect(response.status).toBe(200);
  const body = (await response.json()) as { current: unknown; changes: { changeId: number }[] };
  expect(body.current).toEqual({ state: "stopped", message: null, changedAt: AT.toISOString() });
  expect(body.changes.map((c) => c.changeId)).toEqual([2, 1]);
  expect(body.changes[0]).toEqual({
    changeId: 2,
    state: "stopped",
    message: null,
    reason: "Planirana nadogradnja.",
    changedAt: AT.toISOString(),
    actorId: OPERATOR,
    actorInstitutionId: FAK_A,
  });
  // The log first, so a refusal comes before any state is read.
  expect(statements.map((s) => s.text.includes("app.app_state_changes()"))).toEqual([true, false]);
  expect(statements.every((s) => s.token === TOKEN)).toBe(true);
});

it("the operator switches with a reason: one row of the log, one trail record without the reason", async () => {
  database(RUNNING, [], echo);
  // The public read is kept before the switch...
  await get(server, PUBLIC, false);
  const response = await put(
    server,
    JSON.stringify({ state: "stopped", reason: "Planirana nadogradnja.", message: "Do 18:00." }),
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    change: {
      changeId: 7,
      state: "stopped",
      message: "Do 18:00.",
      reason: "Planirana nadogradnja.",
      changedAt: AT.toISOString(),
      actorId: OPERATOR,
      actorInstitutionId: FAK_A,
    },
  });
  expect(switches().map((s) => [s.token, s.values])).toEqual([
    [TOKEN, ["stopped", "Planirana nadogradnja.", "Do 18:00."]],
  ]);
  await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(1));
  const record = log.mock.calls[0]![0] as { event: string; fields: Record<string, unknown> };
  expect(records()).toEqual([{ ...failed, fields: { ...failed.fields, outcome: "succeeded" } }]);
  expect(record.event).toBe("admin.action");
  expect(JSON.stringify(record)).not.toContain("Planirana");
  // One action record: the operator, the row of the log, never the reason.
  expect(appended).toEqual([
    {
      actorKind: "account",
      actorId: OPERATOR,
      actorRole: "operator",
      systemJob: null,
      action: "app_state_changed",
      subjectKind: "app_state_change",
      subjectId: "7",
      requestId: REQUEST_ID,
      sessionId: null,
      // KONZ-UREDJAJ-SRV: the device of the presented session, issued by the server.
      deviceLabel: deviceLabel(TOKEN),
    },
  ]);
  // ...and this process forgets it at once: the next read asks the database.
  database({ state: "stopped", message: "Do 18:00.", changedAt: AT }, [], echo);
  const after = await get(server, PUBLIC, false);
  expect(((await after.json()) as { state: string }).state).toBe("stopped");
});

it("a missing message is null; the same state and message is 409, recorded as failed", async () => {
  database(RUNNING, [], echo);
  expect((await put(server, JSON.stringify({ state: "running", reason: "Gotovo." }))).status).toBe(
    200,
  );
  expect(switches()[0]?.values).toEqual(["running", "Gotovo.", null]);
  answer.mockImplementation(() => coded("ZD409"));
  const again = await put(server, JSON.stringify({ state: "running", reason: "Gotovo." }));
  expect(again.status).toBe(409);
  expect(await again.json()).toMatchObject({ code: "conflict" });
  await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(2));
  expect(records()[1]).toEqual(failed);
});

it.each([
  ["no reason", { state: "stopped" }],
  ["a reason of two characters", { state: "stopped", reason: "ok" }],
  ["a reason of 501 characters", { state: "stopped", reason: "r".repeat(501) }],
  ["a reason with a leading space", { state: "stopped", reason: " Nadogradnja." }],
  ["a reason with a line feed", { state: "stopped", reason: "Nadogradnja\nbaze." }],
  ["a reason with a C1 control", { state: "stopped", reason: "Nadogradnja\u0085baze." }],
  ["a reason with a no-break space at the end", { state: "stopped", reason: "Nadogradnja. " }],
  ["an unknown state", { state: "paused", reason: "Nadogradnja." }],
  ["an empty message", { state: "stopped", reason: "Nadogradnja.", message: "" }],
  [
    "a message of 281 characters",
    { state: "stopped", reason: "Nadogradnja.", message: "m".repeat(281) },
  ],
  ["a message with a tab", { state: "stopped", reason: "Nadogradnja.", message: "Do\t18." }],
  ["an unknown field", { state: "stopped", reason: "Nadogradnja.", force: true }],
])("%s is 422 and reaches no database", async (_name, body) => {
  database(RUNNING, [], echo);
  const response = await put(server, JSON.stringify(body));
  expect(response.status).toBe(422);
  expect(switches()).toEqual([]);
});

it("a lone surrogate is 422, never a database error", async () => {
  database(RUNNING, [], echo);
  const response = await put(server, '{"state":"stopped","reason":"Nadogradnja \\ud800 baze."}');
  expect(response.status).toBe(422);
  expect(switches()).toEqual([]);
});

it("500 code points of reason are accepted, counted as code points not UTF-16 units", async () => {
  database(RUNNING, [], echo);
  const reason = "𝔇".repeat(500);
  expect((await put(server, JSON.stringify({ state: "stopped", reason }))).status).toBe(200);
});

it("bad JSON is 400, another media type 415", async () => {
  expect((await put(server, '{"state":')).status).toBe(400);
  expect(
    (
      await put(server, JSON.stringify({ state: "stopped", reason: "x".repeat(3) }), {
        "content-type": "text/plain",
      })
    ).status,
  ).toBe(415);
  expect(switches()).toEqual([]);
});

it("a database answer that is not the asked switch, or an unknown error, is 503", async () => {
  database(RUNNING, [], () => [row("7", "running", "Nešto drugo.", null)]);
  expect(
    (await put(server, JSON.stringify({ state: "stopped", reason: "Nadogradnja." }))).status,
  ).toBe(503);
  database(RUNNING, [], () => new Error("connection lost"));
  expect(
    (await put(server, JSON.stringify({ state: "stopped", reason: "Nadogradnja." }))).status,
  ).toBe(503);
  await vi.waitFor(() => expect(records()).toEqual([failed, failed]));
});
