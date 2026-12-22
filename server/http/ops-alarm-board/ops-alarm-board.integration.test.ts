import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

import type { ActorTransaction, WithActor } from "../../database/index.ts";

import {
  createDatabases,
  createLayers,
  createOperatorTrail,
  startServer,
  type Running,
} from "../index.ts";
import { createOpsAlarmBoardRoutesFor } from "./index.ts";

// NF-O-ALARMI-SRV. Step 8 is the real one: `server` lists every account as an
// operator with a confirmed second factor, `closed` has no operator list. The
// database is a fake that answers by the function a statement calls, as the
// database would for an operator; `coded` makes it refuse. All ids, times and
// texts are invented.
const ALARMS = "/api/v1/ops/alarms";
const ACKNOWLEDGE = "/api/v1/ops/alarms/acknowledgments";
const INCIDENTS = "/api/v1/ops/incidents";
const UPDATES = "/api/v1/ops/incidents/updates";
const NOTICES = "/api/v1/service-notices";
const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "O".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const OPERATOR = "acc00000-0000-4000-8000-0000000000f1";
const ALARM = "a1a10000-0000-4000-8000-000000000001";
const INCIDENT = "c0c00000-0000-4000-8000-000000000001";
const ENTRY = "e0e00000-0000-4000-8000-000000000001";
const FAK_A = "0e1f2a3b-4c5d-4e6f-8a7b-9c0d1e2f3a01";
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

const incidentRow = (over: Record<string, unknown> = {}) => ({
  incidentId: INCIDENT,
  institutionId: FAK_A,
  alarmId: ALARM,
  state: "investigating",
  publicMessage: "Predaja radova kasni.",
  openedAt: AT,
  updatedAt: AT,
  resolvedAt: null,
  ...over,
});

type Fn = "alarms" | "acknowledge" | "open" | "update" | "incidents" | "journal" | "notices";

/** The operator's database: every call passes; `refuse` makes one function throw. */
function database(refuse: Partial<Record<Fn, Error>> = {}) {
  answer.mockImplementation((text, values) => {
    if (text.includes("app.operator_ops_alarms(")) {
      return (
        refuse.alarms ?? [
          {
            alarmId: ALARM,
            kind: "ready_storage",
            category: "operational",
            firstRaisedAt: AT,
            lastRaisedAt: LATER,
            raiseCount: 3,
            resolvedAt: null,
            acknowledgedAt: null,
            acknowledgedBy: null,
          },
        ]
      );
    }
    if (text.includes("app.operator_ops_alarm_acknowledge(")) {
      return (
        refuse.acknowledge ?? [
          {
            alarmId: values?.[0],
            acknowledgedAt: LATER,
            acknowledgedBy: OPERATOR,
            changed: true,
            operatorId: OPERATOR,
          },
        ]
      );
    }
    if (text.includes("app.operator_ops_incident_open(")) {
      const [institutionId, alarmId, state, , publicMessage] = values ?? [];
      return (
        refuse.open ?? [
          {
            ...incidentRow({ institutionId, alarmId, state, publicMessage }),
            operatorId: OPERATOR,
          },
        ]
      );
    }
    if (text.includes("app.operator_ops_incident_open_with_key(")) {
      const [, institutionId, alarmId, state, , publicMessage] = values ?? [];
      return (
        refuse.open ?? [
          {
            ...incidentRow({ institutionId, alarmId, state, publicMessage }),
            operatorId: OPERATOR,
            replayed: false,
          },
        ]
      );
    }
    if (text.includes("app.operator_ops_incident_update_with_key(")) {
      // A repeat: the incident as it is now, not as this request asked.
      const [incidentId] = values ?? [];
      return (
        refuse.update ?? [{ ...incidentRow({ incidentId }), operatorId: OPERATOR, replayed: true }]
      );
    }
    if (text.includes("app.operator_ops_incident_update(")) {
      const [incidentId, state, , publicMessage] = values ?? [];
      const resolvedAt = state === "resolved" ? LATER : null;
      return (
        refuse.update ?? [
          {
            ...incidentRow({ incidentId, state, publicMessage, updatedAt: LATER, resolvedAt }),
            operatorId: OPERATOR,
          },
        ]
      );
    }
    if (text.includes("app.operator_ops_incidents(")) return refuse.incidents ?? [incidentRow()];
    if (text.includes("app.operator_ops_journal(")) {
      return (
        refuse.journal ?? [
          {
            entryId: ENTRY,
            kind: "incident_opened",
            alarmId: null,
            incidentId: INCIDENT,
            state: "investigating",
            note: "Spremište ne odgovara.\nProvjeravamo.",
            publicMessage: "Predaja radova kasni.",
            operatorId: OPERATOR,
            at: AT,
          },
        ]
      );
    }
    if (text.includes("app.my_ops_notices()")) {
      return (
        refuse.notices ?? [
          {
            incidentId: INCIDENT,
            everyone: false,
            state: "investigating",
            message: "Predaja radova kasni.",
            openedAt: AT,
            updatedAt: AT,
            resolvedAt: null,
          },
        ]
      );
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
    routes: createOpsAlarmBoardRoutesFor({ withActor }, { trail }),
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
  log.mockClear();
});

// SIG-OPERATER-TRAG: the real trail over a fake log; the session is the operator's.
const log = vi.fn(async (_record: unknown) => ({ ok: true }) as never);
const trail = createOperatorTrail({
  actors: {
    currentActor: async () => ({ userId: OPERATOR, institutionId: FAK_A }),
    currentActorWithInstitution: () => Promise.reject(new Error("not read")),
  } as never,
  write: log,
  now: () => AT,
});
/** The one trail record a write leaves: its action and outcome. */
async function recorded(action: string, outcome: "succeeded" | "failed"): Promise<void> {
  await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(1));
  expect(log.mock.calls[0]![0]).toMatchObject({
    event: "admin.action",
    accountKind: "operator",
    fields: { action, outcome, institutionId: FAK_A, userId: OPERATOR },
  });
}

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

const OPEN = {
  institutionId: FAK_A,
  alarmId: ALARM,
  state: "investigating",
  note: "Spremište ne odgovara.\nProvjeravamo.",
  publicMessage: "Predaja radova kasni.",
};
const UPDATE = { incidentId: INCIDENT, state: "resolved", note: "Riješeno.", publicMessage: null };

it("lists the alarms, open first, for the operator (200)", async () => {
  database();
  const response = await get(ALARMS);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({
    alarms: [
      {
        alarmId: ALARM,
        kind: "ready_storage",
        category: "operational",
        firstRaisedAt: "2026-12-10T09:00:00.000Z",
        lastRaisedAt: "2026-12-10T09:30:00.000Z",
        raiseCount: 3,
        resolvedAt: null,
        acknowledgedAt: null,
        acknowledgedBy: null,
      },
    ],
    truncated: false,
  });
  // One more than a page, so the store knows whether more exist.
  expect(called("app.operator_ops_alarms(").map((s) => s.values)).toEqual([[1001]]);
});

it("acknowledges an alarm (200)", async () => {
  database();
  const response = await post(ACKNOWLEDGE, { alarmId: ALARM });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    alarmId: ALARM,
    acknowledgedAt: "2026-12-10T09:30:00.000Z",
    acknowledgedBy: OPERATOR,
    changed: true,
  });
  expect(called("app.operator_ops_alarm_acknowledge(").map((s) => s.values)).toEqual([[ALARM]]);
  await recorded("acknowledge_alarm", "succeeded");
});

it("opens an incident and passes the operator's input as it came (200)", async () => {
  database();
  const response = await post(INCIDENTS, OPEN);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    incidentId: INCIDENT,
    institutionId: FAK_A,
    alarmId: ALARM,
    state: "investigating",
    publicMessage: "Predaja radova kasni.",
    openedAt: "2026-12-10T09:00:00.000Z",
    updatedAt: "2026-12-10T09:00:00.000Z",
    resolvedAt: null,
  });
  expect(called("app.operator_ops_incident_open(").map((s) => s.values)).toEqual([
    [FAK_A, ALARM, "investigating", OPEN.note, OPEN.publicMessage],
  ]);
  await recorded("open_incident", "succeeded");
});

it("resolves an incident (200)", async () => {
  database();
  const response = await post(UPDATES, UPDATE);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    incidentId: INCIDENT,
    state: "resolved",
    publicMessage: null,
    resolvedAt: "2026-12-10T09:30:00.000Z",
  });
  await recorded("update_incident", "succeeded");
});

it("reads the incidents and the journal with its notes (200)", async () => {
  database();
  const response = await get(INCIDENTS);
  expect(response.status).toBe(200);
  const body = (await response.json()) as {
    incidents: unknown[];
    journal: { note: string }[];
    truncated: boolean;
  };
  expect(body.incidents).toHaveLength(1);
  expect(body.journal[0]!.note).toBe("Spremište ne odgovara.\nProvjeravamo.");
  expect(body.truncated).toBe(false);
});

it("gives an institution its notices and never a note or the operator (200)", async () => {
  database();
  const response = await get(NOTICES);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    notices: [
      {
        incidentId: INCIDENT,
        everyone: false,
        state: "investigating",
        message: "Predaja radova kasni.",
        openedAt: "2026-12-10T09:00:00.000Z",
        updatedAt: "2026-12-10T09:00:00.000Z",
        resolvedAt: null,
      },
    ],
  });
});

it("answers 401 without a session, on every route, before the database", async () => {
  database();
  expect((await get(ALARMS, {})).status).toBe(401);
  expect((await get(INCIDENTS, {})).status).toBe(401);
  expect((await post(ACKNOWLEDGE, { alarmId: ALARM }, server, "")).status).toBe(401);
  expect((await post(INCIDENTS, OPEN, server, "")).status).toBe(401);
  expect((await post(UPDATES, UPDATE, server, "")).status).toBe(401);
  const notices = await get(NOTICES, {});
  expect(notices.status).toBe(401);
  expect(((await notices.json()) as { code: string }).code).toBe("unauthorized");
  expect(statements).toEqual([]);
});

it("step 8 keeps an account off the operator list out: 403 before the database", async () => {
  database();
  expect((await get(ALARMS, { cookie: COOKIE }, closed)).status).toBe(403);
  expect((await post(INCIDENTS, OPEN, closed)).status).toBe(403);
  expect((await post(ACKNOWLEDGE, { alarmId: ALARM }, closed)).status).toBe(403);
  expect(statements).toEqual([]);
});

it("the notices are no operator path: step 8 does not stop them", async () => {
  database();
  expect((await get(NOTICES, { cookie: COOKIE }, closed)).status).toBe(200);
});

it("the database's refusal of a non-operator is 403", async () => {
  database({ alarms: coded("ZD403"), open: coded("ZD403") });
  expect((await get(ALARMS)).status).toBe(403);
  expect((await post(INCIDENTS, OPEN)).status).toBe(403);
  await recorded("open_incident", "failed");
});

it("an unknown alarm, institution or incident is 404", async () => {
  database({ acknowledge: coded("ZD404"), open: coded("ZD404"), update: coded("ZD404") });
  expect((await post(ACKNOWLEDGE, { alarmId: ALARM })).status).toBe(404);
  expect((await post(INCIDENTS, OPEN)).status).toBe(404);
  expect((await post(UPDATES, UPDATE)).status).toBe(404);
});

it("a resolved incident is 409; the acknowledgment, which knows no 409, is then 503", async () => {
  database({ update: coded("ZD409"), acknowledge: coded("ZD409") });
  const response = await post(UPDATES, UPDATE);
  expect(response.status).toBe(409);
  expect(((await response.json()) as { code: string }).code).toBe("conflict");
  expect((await post(ACKNOWLEDGE, { alarmId: ALARM })).status).toBe(503);
});

it.each([
  ["opening resolved", INCIDENTS, { ...OPEN, state: "resolved" }],
  ["an empty note", INCIDENTS, { ...OPEN, note: "" }],
  ["a note with a tab", INCIDENTS, { ...OPEN, note: "a\tb" }],
  ["a message with a trailing space", INCIDENTS, { ...OPEN, publicMessage: "Kasni. " }],
  ["a message too long", INCIDENTS, { ...OPEN, publicMessage: "x".repeat(501) }],
  [
    "a missing field",
    INCIDENTS,
    { institutionId: FAK_A, alarmId: null, state: "investigating", note: "n" },
  ],
  ["an unknown field", INCIDENTS, { ...OPEN, userId: OPERATOR }],
  ["an unknown state", UPDATES, { ...UPDATE, state: "closed" }],
  ["an incident id that is no UUID", UPDATES, { ...UPDATE, incidentId: "1" }],
  ["an alarm id that is no UUID", ACKNOWLEDGE, { alarmId: "storage" }],
])("%s is 422 and reaches no database", async (_why, path, body) => {
  database();
  const response = await post(path, body);
  expect(response.status).toBe(422);
  expect(((await response.json()) as { code: string }).code).toBe("invalid_input");
  expect(statements).toEqual([]);
});

it("a query on a read is 422", async () => {
  database();
  expect((await get(`${ALARMS}?state=open`)).status).toBe(422);
  expect((await get(`${INCIDENTS}?limit=1`)).status).toBe(422);
  expect((await get(`${NOTICES}?institutionId=${FAK_A}`)).status).toBe(422);
  expect(statements).toEqual([]);
});

it("a cross-site read is 403", async () => {
  database();
  expect((await get(ALARMS, { cookie: COOKIE, "sec-fetch-site": "cross-site" })).status).toBe(403);
  expect((await get(NOTICES, { cookie: COOKIE, "sec-fetch-site": "same-site" })).status).toBe(403);
});

it("a row outside its shape or a failing database is 503", async () => {
  database({
    notices: [{ incidentId: INCIDENT, everyone: false, state: "suspicious" }] as never,
    alarms: coded("XX000"),
  });
  expect((await get(NOTICES)).status).toBe(503);
  expect((await get(ALARMS)).status).toBe(503);
});

// ARH-S9b: a key as a client may write it, and as it reaches the port or the query.
const KEY = "0F0F0F0F-0000-4000-8000-0000000000AB";
const STORED_KEY = "0f0f0f0f-0000-4000-8000-0000000000ab";

it("ARH-S9b: a repeat is 200 with the incident as it stands now, not as it was opened", async () => {
  const now = { ...incidentRow({ state: "monitoring" }), operatorId: OPERATOR, replayed: true };
  database({ open: [now] as never, update: [now] as never });
  for (const [path, body] of [
    [INCIDENTS, OPEN],
    [UPDATES, UPDATE],
  ] as const) {
    const repeated = await post(path, { ...body, requestKey: KEY });
    expect(repeated.status).toBe(200);
    expect(await repeated.json()).toMatchObject({ incidentId: INCIDENT, state: "monitoring" });
  }
});

it("ARH-S9b: opens and updates an incident with the request key (200)", async () => {
  database();
  expect((await post(INCIDENTS, { ...OPEN, requestKey: KEY })).status).toBe(200);
  expect(called("app.operator_ops_incident_open_with_key(").map((s) => s.values)).toEqual([
    [STORED_KEY, FAK_A, ALARM, "investigating", OPEN.note, OPEN.publicMessage],
  ]);
  const repeated = await post(UPDATES, { ...UPDATE, requestKey: KEY });
  expect(repeated.status).toBe(200);
  expect(await repeated.json()).toMatchObject({ incidentId: INCIDENT, state: "investigating" });
  expect(called("app.operator_ops_incident_update_with_key(").map((s) => s.values)).toEqual([
    [INCIDENT, STORED_KEY, "resolved", UPDATE.note, null],
  ]);
});

it("ARH-S9b: other content under the key is the refusal each route declares", async () => {
  database({ open: coded("ZD409"), update: coded("ZD409") });
  expect((await post(INCIDENTS, { ...OPEN, requestKey: KEY })).status).toBe(422);
  expect((await post(UPDATES, { ...UPDATE, requestKey: KEY })).status).toBe(409);
  const before = called("_with_key(").length;
  expect((await post(INCIDENTS, { ...OPEN, requestKey: "nije-uuid" })).status).toBe(422);
  expect((await post(UPDATES, { ...UPDATE, requestKey: "nije-uuid" })).status).toBe(422);
  expect(called("_with_key(")).toHaveLength(before);
});
