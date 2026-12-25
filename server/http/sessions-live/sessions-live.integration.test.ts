import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

import type { SessionsLive } from "../../contracts/index.ts";
import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { createActionRecorder } from "../../log/index.ts";
import { deviceLabel } from "../../session/index.ts";

import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { createSessionsLiveRoutesFor } from "./index.ts";

// SRV-OP-SESIJE-UZIVO. Step 8 is the real one: `server` lists every account as
// an operator with a confirmed second factor, `closed` has no operator list.
// The database is a fake that answers by the function a statement calls; all
// ids and times are invented.
const OPS = "/api/v1/ops/sessions/live";
const INSTITUTION = "/api/v1/institution/sessions/live";
const TOKEN = "T".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const FAK_A = "0e1f2a3b-4c5d-4e6f-8a7b-9c0d1e2f3a01";
const FAK_B = "0e1f2a3b-4c5d-4e6f-8a7b-9c0d1e2f3a02";
const VIEWER = "acc00000-0000-4000-8000-0000000000ff";
const AS_OF = new Date("2026-12-03T09:15:00.000Z");

type Statement = { text: string; values: unknown[] | undefined };
const statements: Statement[] = [];
const answer = vi.fn<(text: string, values: unknown[] | undefined) => unknown>();
const withActor: WithActor = (token, run) => {
  expect(token).toBe(TOKEN);
  return run({
    query: async (text: string, values?: unknown[]) => {
      statements.push({ text, values });
      const result = answer(text, values);
      if (result instanceof Error) throw result;
      return { rows: result } as never;
    },
  } as ActorTransaction);
};
const log = vi.fn(async (_record: unknown) => ({ ok: true }) as never);
// KONZ-ZAPIS-SRV: the real check of the action record over a fake store.
const appended: unknown[] = [];
const recordAction = createActionRecorder({ store: { append: (row) => appended.push(row) } });
const REQUEST_ID = expect.stringMatching(
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u,
);
let server: Running;
let closed: Running;

const coded = (code: string) => Object.assign(new Error(code), { code });

const session = (n: number, role: string, institutionId = FAK_A) => ({
  sessionId: `5e550000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  issuedAt: new Date(Date.UTC(2026, 11, 3, 8, 0, 0, n)),
  lastSeenAt: new Date("2026-12-03T09:10:00.000Z"),
  userId: `acc00000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  institutionId,
  role,
});

function database(page: unknown[], counts: unknown[]) {
  answer.mockImplementation((text) => {
    if (text.includes("_live_session_counts()")) return counts;
    if (text.includes("_live_sessions(")) return page;
    if (text.includes("app.current_actor()")) {
      return [{ asOf: AS_OF, userId: VIEWER, institutionId: FAK_A }];
    }
    // KONZ-UREDJAJ-TRAJNI-SRV: a session opened before the device cookie.
    if (text.includes("app.session_device_label()")) return [{ label: null }];
    return new Error(`unexpected statement: ${text}`);
  });
}

async function start(layers: Parameters<typeof createLayers>[0]): Promise<Running> {
  return startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers(layers),
    databases: createDatabases(),
    routes: createSessionsLiveRoutesFor(
      { withActor },
      { log, record: recordAction, now: () => AS_OF },
    ),
  });
}

beforeAll(async () => {
  const expectedOrigin = "https://ductura.example.invalid";
  server = await start({
    expectedOrigin,
    operators: async () => "listed",
    secondFactor: async () => "confirmed",
  });
  closed = await start({ expectedOrigin });
});
afterAll(async () => {
  await server.close();
  await closed.close();
});
beforeEach(() => {
  answer.mockReset();
  log.mockClear();
  appended.length = 0;
  statements.length = 0;
});

function get(path: string, headers: Record<string, string> = { cookie: COOKIE }, at = server) {
  return fetch(`http://127.0.0.1:${at.port}${path}`, { headers });
}

it("gives the administrator the counts and a page of the own institution, without a token or a name", async () => {
  database(
    [session(1, "teacher"), session(2, "student"), session(3, "institution_admin")],
    [
      { institutionId: FAK_A, role: "institution_admin", sessions: 1 },
      { institutionId: FAK_A, role: "student", sessions: 1 },
      { institutionId: FAK_A, role: "teacher", sessions: 1 },
    ],
  );
  const response = await get(INSTITUTION);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const body = (await response.json()) as SessionsLive;
  expect(body).toEqual({
    asOf: "2026-12-03T09:15:00.000Z",
    total: 3,
    byRole: [
      { role: "institution_admin", sessions: 1 },
      { role: "network_engineer", sessions: 0 },
      { role: "mentor", sessions: 0 },
      { role: "teacher", sessions: 1 },
      { role: "student", sessions: 1 },
      { role: "none", sessions: 0 },
    ],
    byInstitution: [{ institutionId: FAK_A, sessions: 3 }],
    sessions: [1, 2, 3].map((n) => ({
      sessionId: `5e550000-0000-4000-8000-${String(n).padStart(12, "0")}`,
      issuedAt: `2026-12-03T08:00:00.00${n}Z`,
      lastSeenAt: "2026-12-03T09:10:00.000Z",
      userId: `acc00000-0000-4000-8000-${String(n).padStart(12, "0")}`,
      role: ["teacher", "student", "institution_admin"][n - 1],
      institutionId: FAK_A,
    })),
    next: null,
  });
  // The institution's functions, never the operator's; the cursor is empty.
  expect(statements.map((s) => s.text.match(/app\.\w+/u)?.[0])).toEqual([
    "app.institution_live_session_counts",
    "app.institution_live_sessions",
    "app.current_actor",
    "app.session_device_label",
  ]);
  expect(statements[1]!.values).toEqual([null, null]);
  await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(1));
  await vi.waitFor(() => expect(appended).toHaveLength(4));
  expect(log.mock.calls[0]![0]).toEqual({
    time: "2026-12-03T09:15:00.000Z",
    event: "operator.sessions_viewed",
    requestId: expect.stringMatching(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
    ),
    accountKind: "institution_admin",
    fields: { scope: "institution", institutionId: FAK_A, userId: VIEWER, returned: 3 },
  });
  expect(appended).toEqual([
    {
      actorKind: "account",
      actorId: VIEWER,
      actorRole: "institution_admin",
      systemJob: null,
      action: "sessions_viewed",
      subjectKind: "institution",
      subjectId: FAK_A,
      requestId: REQUEST_ID,
      sessionId: null,
      // KONZ-UREDJAJ-SRV: the device of the presented session, issued by the server.
      deviceLabel: deviceLabel(TOKEN),
    },
    // KONZ-PREGLED-VIDLJIV-SRV: and one per account shown, for its own view.
    ...[1, 2, 3].map((n) => ({
      actorKind: "account",
      actorId: VIEWER,
      actorRole: "institution_admin",
      systemJob: null,
      action: "sessions_viewed",
      subjectKind: "account",
      subjectId: `acc00000-0000-4000-8000-${String(n).padStart(12, "0")}`,
      requestId: REQUEST_ID,
      sessionId: null,
      deviceLabel: deviceLabel(TOKEN),
    })),
  ]);
  const requestIds = new Set(appended.map((row) => (row as { requestId: string }).requestId));
  expect(requestIds.size).toBe(1);
});

it("records each other account once, and never the reader's own account", async () => {
  const twice = session(2, "student");
  database(
    [
      session(1, "teacher"),
      twice,
      { ...session(3, "student"), userId: twice.userId },
      { ...session(4, "institution_admin"), userId: VIEWER },
    ],
    [{ institutionId: FAK_A, role: "student", sessions: 4 }],
  );
  const response = await get(INSTITUTION);
  expect(response.status).toBe(200);
  await response.json();
  await vi.waitFor(() => expect(appended).toHaveLength(3));
  expect(appended.map((row) => (row as { subjectId: string }).subjectId)).toEqual([
    FAK_A,
    session(1, "teacher").userId,
    twice.userId,
  ]);
});

it("gives the operator every institution and a cursor when the page is full", async () => {
  const page = Array.from({ length: 100 }, (_, i) =>
    session(i + 1, "none", i < 60 ? FAK_A : FAK_B),
  );
  database(page, [
    { institutionId: FAK_B, role: "none", sessions: 41 },
    { institutionId: FAK_A, role: "none", sessions: 60 },
    { institutionId: FAK_A, role: "mentor", sessions: 2 },
  ]);
  const response = await get(
    `${OPS}?afterIssuedAt=2026-12-03T07:59:59.999Z&afterSessionId=5e550000-0000-4000-8000-000000000000`,
  );
  expect(response.status).toBe(200);
  const body = (await response.json()) as SessionsLive;
  expect(body.total).toBe(103);
  expect(body.byInstitution).toEqual([
    { institutionId: FAK_A, sessions: 62 },
    { institutionId: FAK_B, sessions: 41 },
  ]);
  expect(body.sessions).toHaveLength(100);
  expect(body.next).toEqual({
    afterIssuedAt: "2026-12-03T08:00:00.100Z",
    afterSessionId: "5e550000-0000-4000-8000-000000000100",
  });
  expect(statements.map((s) => s.text.match(/app\.\w+/u)?.[0])).toEqual([
    "app.operator_live_session_counts",
    "app.operator_live_sessions",
    "app.current_actor",
    "app.session_device_label",
  ]);
  expect(statements[1]!.values).toEqual([
    "2026-12-03T07:59:59.999Z",
    "5e550000-0000-4000-8000-000000000000",
  ]);
  await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(1));
  expect(log.mock.calls[0]![0]).toMatchObject({
    accountKind: "anonymous",
    fields: { scope: "all", institutionId: FAK_A, userId: VIEWER, returned: 100 },
  });
  // The read itself, then one record for each of the 100 accounts on the page.
  expect(appended).toHaveLength(101);
  expect(appended[0]).toMatchObject({
    actorId: VIEWER,
    actorRole: "operator",
    action: "sessions_viewed",
    subjectKind: "none",
    subjectId: null,
  });
  expect(appended.slice(1)).toEqual(
    page.map((shown) =>
      expect.objectContaining({
        actorId: VIEWER,
        actorRole: "operator",
        action: "sessions_viewed",
        subjectKind: "account",
        subjectId: shown.userId,
      }),
    ),
  );
});

it("keeps the operator path closed without the operator list (step 8), reading nothing", async () => {
  database([], []);
  const response = await get(OPS, { cookie: COOKIE }, closed);
  expect(response.status).toBe(403);
  expect(answer).not.toHaveBeenCalled();
  expect(log).not.toHaveBeenCalled();
  expect(appended).toEqual([]);
});

it.each([
  ["ZD403", 403, "forbidden"],
  ["ZD401", 401, "unauthorized"],
  ["ZD422", 422, "invalid_input"],
  ["XX000", 503, "unavailable"],
])("answers the database's %s as %i, with no log record", async (code, status, error) => {
  answer.mockImplementation(() => coded(code));
  const response = await get(INSTITUTION);
  expect(response.status).toBe(status);
  expect(((await response.json()) as { error: string }).error).toBe(error);
  expect(log).not.toHaveBeenCalled();
});

it("refuses a row outside the contract as 503, never a shorter page", async () => {
  const leak = { ...session(1, "teacher"), sessionId: "a".repeat(64) };
  database([leak], [{ institutionId: FAK_A, role: "teacher", sessions: 1 }]);
  expect((await get(INSTITUTION)).status).toBe(503);
  database([session(1, "operator")], [{ institutionId: FAK_A, role: "teacher", sessions: 1 }]);
  expect((await get(INSTITUTION)).status).toBe(503);
  expect(log).not.toHaveBeenCalled();
});

it.each([
  "?afterIssuedAt=2026-12-03T08:00:00.000Z",
  "?afterSessionId=5e550000-0000-4000-8000-000000000001",
  "?afterIssuedAt=2026-02-30T08:00:00.000Z&afterSessionId=5e550000-0000-4000-8000-000000000001",
  "?afterIssuedAt=0000-02-03T08:00:00.000Z&afterSessionId=5e550000-0000-4000-8000-000000000001",
  "?afterIssuedAt=2026-12-03T08:00:00Z&afterSessionId=5e550000-0000-4000-8000-000000000001",
  "?afterIssuedAt=2026-12-03T08:00:00.000Z&afterSessionId=5E550000-0000-4000-8000-000000000001",
  "?afterIssuedAt=2026-12-03T08:00:00.000Z&afterIssuedAt=2026-12-03T08:00:00.000Z",
  "?afterIssuedAt=2026-12-03T08:00:00.000Z&afterSessionId=5e550000-0000-4000-8000-000000000001&institution=x",
  "?institutionId=0e1f2a3b-4c5d-4e6f-8a7b-9c0d1e2f3a02",
])("refuses the query %s with 422 and reads nothing", async (query) => {
  database([], []);
  for (const path of [OPS, INSTITUTION]) {
    const response = await get(`${path}${query}`);
    expect(response.status).toBe(422);
  }
  expect(answer).not.toHaveBeenCalled();
});

it("refuses a cross-site read and a request without a session before the database", async () => {
  database([], []);
  expect((await get(INSTITUTION, { cookie: COOKIE, "sec-fetch-site": "cross-site" })).status).toBe(
    403,
  );
  expect((await get(INSTITUTION, {})).status).toBe(401);
  expect(answer).not.toHaveBeenCalled();
});

it("answers an empty institution with every role at 0 and no cursor", async () => {
  database([], []);
  const body = (await (await get(INSTITUTION)).json()) as SessionsLive;
  expect(body.total).toBe(0);
  expect(body.byRole.map((r) => r.sessions)).toEqual([0, 0, 0, 0, 0, 0]);
  expect(body.byInstitution).toEqual([]);
  expect(body.next).toBeNull();
});
