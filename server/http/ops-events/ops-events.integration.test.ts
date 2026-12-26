import { readFileSync } from "node:fs";
import { isIP } from "node:net";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createOperatorLogReader,
  operatorLogReader,
  type OperatorLogQuery,
} from "../../database/index.ts";

import type { LogRecord } from "../../log/index.ts";
import {
  createDatabases,
  createLayers,
  startServer,
  trafficLogFor,
  type Running,
} from "../index.ts";
import { createOpsEventsRouteFor } from "./index.ts";

// DAN-843-2: GET /api/v1/ops/events behind the real step 8 of the pipeline,
// over a fake query of operator_log. Every token, id and value is invented;
// every address is of a documentation range (RFC 5737, RFC 3849).
const PATH = "/api/v1/ops/events";
const TOKEN = "izmisljeni-token-operatora-0000000000000000";
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const FROM = "2026-11-18T00:00:00Z";
const TO = "2026-11-18T12:00:00Z";
const WINDOW = `?from=${FROM}&to=${TO}`;

type Vector = {
  name: string;
  request: { query: Record<string, string>; headers?: Record<string, string> };
  response: { status: number; contentType: string; body: Record<string, unknown> };
};
type Event = {
  seq: number;
  at: string;
  kind: string;
  requestId: string | null;
  accountKind: string | null;
  fields: Record<string, unknown>;
};
const { vectors } = JSON.parse(
  readFileSync(new URL("../../contracts/vectors/ops.events.get.json", import.meta.url), "utf8"),
) as { vectors: Vector[] };

/** A row as the driver gives it: seq as text (::text), at as a Date, fields parsed. */
const rowOf = (event: Event) => ({ ...event, seq: String(event.seq), at: new Date(event.at) });
const event = (seq: number, change: Partial<Event> = {}): Event => ({
  seq,
  at: "2026-11-18T09:00:00.000Z",
  kind: "traffic.request",
  requestId: "3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f601",
  accountKind: "anonymous",
  fields: { method: "GET", route: PATH, status: 200 },
  ...change,
});

const query = vi.fn<OperatorLogQuery>();
/** app.current_actor() of the main database: only TOKEN is a live session. */
const currentActor = vi.fn(async (token: string) =>
  token === TOKEN
    ? { userId: "0b9f6a2e-4c1d-4e8a-9f3b-5a6c7d8e9f01", institutionId: null }
    : { userId: null, institutionId: null },
);
const actorReader = { currentActor };
const seen: string[] = [];
const servers: Running[] = [];
let open: Running;
let closed: Running;
let unconfirmed: Running;
let notListed: Running;
let down: Running;
let unset: Running;

async function start(
  layers: Parameters<typeof createLayers>[0],
  operatorLog = createOperatorLogReader(query),
): Promise<Running> {
  const running = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers(layers),
    databases: createDatabases(),
    routes: [createOpsEventsRouteFor({ operatorLog }, { actorReader })],
  });
  servers.push(running);
  return running;
}

beforeAll(async () => {
  const expectedOrigin = "https://ductura.example.invalid";
  // Step 8 with both ports that pass, recording the token each port is asked with.
  open = await start({
    expectedOrigin,
    operators: async (token) => {
      seen.push(`listed:${token}`);
      return "listed";
    },
    secondFactor: async (token) => {
      seen.push(`factor:${token}`);
      return "confirmed";
    },
  });
  // The default of createLayers: no operator list, no second factor.
  closed = await start({ expectedOrigin });
  unconfirmed = await start({ expectedOrigin, operators: async () => "listed" });
  notListed = await start({
    expectedOrigin,
    operators: async () => "not_listed",
    secondFactor: async () => "confirmed",
  });
  down = await start({
    expectedOrigin,
    operators: async () => "unavailable",
    secondFactor: async () => "confirmed",
  });
  // The reader of the server itself, over the registry: LOGS_READER_DATABASE_URL.
  unset = await start(
    { expectedOrigin, operators: async () => "listed", secondFactor: async () => "confirmed" },
    createDatabases().logsReader.operatorLog,
  );
});
afterAll(async () => {
  await Promise.all(servers.map(async (running) => running.close()));
});
beforeEach(() => {
  query.mockReset();
  currentActor.mockClear();
  seen.length = 0;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function get(
  path = `${PATH}${WINDOW}`,
  headers: Record<string, string> = { cookie: COOKIE },
  server = open,
) {
  return fetch(`http://127.0.0.1:${server.port}${path}`, { headers });
}

const pathOf = (q: Record<string, string>) => `${PATH}?${new URLSearchParams(q).toString()}`;

describe("every vector of ops.events.get", () => {
  it.each(vectors.map((v) => [v.name, v] as const))("%s", async (_name, v) => {
    const events = (v.response.body.events ?? []) as Event[];
    if (v.name === "unavailable") query.mockRejectedValue(new Error("invented: logs down"));
    else query.mockResolvedValue({ rows: events.map(rowOf) });
    // no-second-factor is step 8's answer: the account is listed, the factor not confirmed.
    const server = v.response.status === 403 ? unconfirmed : open;
    const response = await get(pathOf(v.request.query), v.request.headers ?? {}, server);
    expect(response.status).toBe(v.response.status);
    expect(response.headers.get("content-type")?.split(";")[0]).toBe(v.response.contentType);
    const body: unknown = await response.json();
    if (v.response.status === 200) expect(body).toEqual(v.response.body);
    else expect(body).toEqual({ ...v.response.body, requestId: expect.any(String) });
    const read = v.response.status === 200 || v.name === "unavailable";
    expect(query).toHaveBeenCalledTimes(read ? 1 : 0);
  });
});

describe("a page", () => {
  it("is in seq order, after the given seq, with next null on a short page", async () => {
    query.mockResolvedValue({ rows: [event(41), event(42), event(45)].map(rowOf) });
    const response = await get(`${PATH}${WINDOW}&after=40`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = (await response.json()) as { events: Event[]; next: unknown };
    expect(body.events.map((e) => e.seq)).toEqual([41, 42, 45]);
    expect(body.next).toBeNull();
    expect(query).toHaveBeenCalledExactlyOnceWith(expect.any(String), [
      "2026-11-18T00:00:00.000Z",
      "2026-11-18T12:00:00.000Z",
      "40",
    ]);
  });

  it("starts after 0 when after is left out", async () => {
    query.mockResolvedValue({ rows: [] });
    expect((await get()).status).toBe(200);
    expect(query.mock.calls[0]?.[1]).toEqual([
      "2026-11-18T00:00:00.000Z",
      "2026-11-18T12:00:00.000Z",
      "0",
    ]);
  });

  it("gives next, the seq of the last event, only on a full page of 1000", async () => {
    const full = Array.from({ length: 1000 }, (_, at) => event(101 + at));
    query.mockResolvedValueOnce({ rows: full.map(rowOf) });
    const page = (await (await get()).json()) as { events: Event[]; next: unknown };
    expect(page.events).toHaveLength(1000);
    expect(page.next).toBe(1100);
    query.mockResolvedValueOnce({ rows: full.slice(0, 999).map(rowOf) });
    const short = (await (await get()).json()) as { events: Event[]; next: unknown };
    expect(short.events).toHaveLength(999);
    expect(short.next).toBeNull();
  });

  it("R-166: keeps every replay attempt and its status across the operator page boundary", async () => {
    // Bridge the real writer and HTTP reader at the fake logs database. No
    // address to mask here (operator_log leaves "none" unchanged, SQL 040).
    const replay = "/api/v1/evidence/replay";
    const team = "/api/v1/evidence/team-changes";
    const attempts = [
      [replay, 200],
      [team, 503],
      [replay, 200],
      [replay, 503],
      [team, 200],
      [replay, 409],
    ] as const;
    const rows = Array.from({ length: 998 }, (_, i) => rowOf(event(i + 1)));
    const write = trafficLogFor({
      query(_sql, values) {
        const {
          time,
          event: kind,
          requestId,
          accountKind,
          fields,
        } = JSON.parse(String(values[1])) as LogRecord;
        rows.push(rowOf({ seq: rows.length + 1, at: time, kind, requestId, accountKind, fields }));
      },
    });
    const details = {
      method: "POST",
      durationMs: 12,
      ip: "none",
      ipRule: "not_checked",
      rateLimit: "not_checked",
    };
    const expected = attempts.map(([route, status], i) =>
      event(999 + i, { fields: { ...details, route, status } }),
    );
    for (const { at, kind, requestId, accountKind, fields } of expected) {
      const result = await write({ time: at, event: kind, requestId, accountKind, fields });
      expect(result.ok).toBe(true);
    }
    query.mockImplementation(async (_sql, values) => ({
      rows: rows.filter((row) => Number(row.seq) > Number(values[2])).slice(0, 1000),
    }));
    const first = (await (await get()).json()) as { events: Event[]; next: number };
    expect(first.next).toBe(1000);
    const second = (await (await get(`${PATH}${WINDOW}&after=${first.next}`)).json()) as {
      events: Event[];
      next: unknown;
    };
    expect(second.next).toBeNull();
    const traffic = [...first.events, ...second.events].filter(
      (e) => e.kind === "traffic.request" && e.fields.method === "POST",
    );
    // Exact equality also excludes extra fields and the operator cookie.
    expect(traffic).toEqual(expected);
  });

  it("allows a window of exactly 24 hours", async () => {
    query.mockResolvedValue({ rows: [] });
    const response = await get(`${PATH}?from=2026-11-17T00:00:00Z&to=2026-11-18T00:00:00Z`);
    expect(response.status).toBe(200);
  });

  it("holds no token, no cookie and no whole address", async () => {
    const masked = event(41, {
      fields: { route: PATH, network: "198.51.100.0/24", network6: "2001:db8::/48" },
    });
    query.mockResolvedValue({ rows: [rowOf(masked)] });
    const response = await get();
    const text = await response.text();
    expect(response.status).toBe(200);
    expect(text).not.toContain(TOKEN);
    expect(text).not.toMatch(/ductus_session|__Host-|cookie/iu);
    expect(response.headers.get("set-cookie")).toBeNull();
    const values = (JSON.parse(text) as { events: Event[] }).events.flatMap((e) =>
      Object.values(e.fields),
    );
    for (const value of values) expect(typeof value === "string" && isIP(value) !== 0).toBe(false);
  });
});

describe("a row the read cannot vouch for makes the whole answer 503", () => {
  it.each([
    ["a whole IPv4 address", event(41, { fields: { client: "198.51.100.7" } })],
    ["a whole IPv6 address", event(41, { fields: { client: "2001:db8::7" } })],
    ["a field name with a secret word", event(41, { fields: { sessionToken: "x" } })],
    ["a kind the contract does not know", event(41, { kind: "Not A Kind" })],
    ["an at outside the window", event(41, { at: "2026-11-18T12:00:00.000Z" })],
  ])("%s", async (_name, bad) => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    query.mockResolvedValue({ rows: [rowOf(event(40)), rowOf(bad)] });
    const response = await get();
    expect(response.status).toBe(503);
    const text = await response.text();
    expect(JSON.parse(text)).toMatchObject({ code: "unavailable" });
    expect(text).not.toMatch(/198\.51\.100\.7|2001:db8::7|sessionToken/u);
    // What the server logs is the class of the error, never a token or a value.
    const logged = error.mock.calls.flat().join("\n");
    expect(logged).toContain("ops.events.get");
    expect(logged).not.toContain(TOKEN);
    expect(logged).not.toMatch(/198\.51\.100\.7|2001:db8::7/u);
  });

  it("when the database is down", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    query.mockRejectedValue(Object.assign(new Error("invented"), { code: "57P01" }));
    expect((await get()).status).toBe(503);
  });
});

describe("the reader login (LOGS_READER_DATABASE_URL)", () => {
  it("without it the read answers 503 and never falls back to the writer's pool", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("LOGS_READER_DATABASE_URL", "");
    // The writer's variable is set: the read must still not use it.
    vi.stubEnv("LOGS_DATABASE_URL", "postgres://writer:invented@db.invalid:5432/ductus_logs");
    const window = {
      from: new Date("2026-11-18T00:00:00Z"),
      to: new Date("2026-11-18T12:00:00Z"),
      after: 0,
    };
    await expect(operatorLogReader(window)).rejects.toThrow("LOGS_READER_DATABASE_URL is not set");
    const response = await get(`${PATH}${WINDOW}`, { cookie: COOKIE }, unset);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: "unavailable", status: 503 });
  });
});

describe("refused before the read", () => {
  it.each([
    ["from equal to to", `?from=${FROM}&to=${FROM}`],
    ["from after to", `?from=${TO}&to=${FROM}`],
    [
      "a window of 24 hours and a millisecond",
      "?from=2026-11-17T00:00:00Z&to=2026-11-18T00:00:00.001Z",
    ],
    ["a window of 25 hours", "?from=2026-11-17T00:00:00Z&to=2026-11-18T01:00:00Z"],
    ["a day the calendar does not have", "?from=2026-02-29T00:00:00Z&to=2026-03-01T00:00:00Z"],
    ["an instant without Z", "?from=2026-11-18T00:00:00&to=2026-11-18T12:00:00Z"],
    ["no to", `?from=${FROM}`],
    ["no query", ""],
    ["after with a leading zero", `${WINDOW}&after=01`],
    ["after below zero", `${WINDOW}&after=-1`],
    ["after past 2^53-1", `${WINDOW}&after=9007199254740992`],
    ["after not a number", `${WINDOW}&after=x`],
    ["a repeated from", `${WINDOW}&from=${FROM}`],
    ["a repeated after", `${WINDOW}&after=1&after=2`],
    ["an unknown parameter", `${WINDOW}&limit=10`],
  ])("422 on %s", async (_name, search) => {
    const response = await get(`${PATH}${search}`);
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ code: "invalid_input" });
    expect(query).not.toHaveBeenCalled();
  });

  it("403 on a read from another site", async () => {
    const response = await get(`${PATH}${WINDOW}`, {
      cookie: COOKIE,
      "sec-fetch-site": "cross-site",
    });
    expect(response.status).toBe(403);
    expect(query).not.toHaveBeenCalled();
  });
});

describe("step 8 of the server decides who reaches the read", () => {
  it("asks the operator list and the second factor with the session token", async () => {
    query.mockResolvedValue({ rows: [] });
    expect((await get()).status).toBe(200);
    expect(seen.sort()).toEqual([`factor:${TOKEN}`, `listed:${TOKEN}`]);
  });

  it("asks the main database whether the session is live, with its token", async () => {
    query.mockResolvedValue({ rows: [] });
    expect((await get()).status).toBe(200);
    expect(currentActor).toHaveBeenCalledExactlyOnceWith(TOKEN);
  });

  it("401 for a session closed or expired, though step 8 lets it through: nothing read", async () => {
    const old = "izmisljeni-token-zatvorene-sesije-000000000";
    const response = await get(`${PATH}${WINDOW}`, { cookie: `__Host-ductus_session=${old}` });
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ code: "unauthenticated" });
    expect(currentActor).toHaveBeenCalledExactlyOnceWith(old);
    expect(query).not.toHaveBeenCalled();
  });

  it("503 when the main database cannot say: nothing read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    currentActor.mockRejectedValueOnce(new Error("invented: main down"));
    const response = await get();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: "unavailable" });
    expect(query).not.toHaveBeenCalled();
  });

  it("401 without a session: no port asked, nothing read", async () => {
    const response = await get(`${PATH}${WINDOW}`, {});
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ code: "unauthenticated" });
    expect(seen).toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });

  it.each([
    ["no operator list (the default)", () => closed, 403],
    ["an account not on the list", () => notListed, 403],
    ["no confirmed second factor", () => unconfirmed, 403],
    ["an operator list that cannot be asked", () => down, 503],
  ] as const)("%s: %i, nothing read", async (_name, which, status) => {
    query.mockResolvedValue({ rows: [] });
    const response = await get(`${PATH}${WINDOW}`, { cookie: COOKIE }, which());
    expect(response.status).toBe(status);
    expect(query).not.toHaveBeenCalled();
  });
});
