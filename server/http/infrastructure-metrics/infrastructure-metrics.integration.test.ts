import { Value } from "@sinclair/typebox/value";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";

import { infrastructureMetricsGet } from "../../contracts/index.ts";
import type { ActorTransaction, HealthReport, WithActor } from "../../database/index.ts";
import { createHostSampler, type HostReading } from "../../metrics/index.ts";

import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { createInfrastructureMetricsRouteFor, rangeOf } from "./index.ts";

// SRV-INFRA-METRIKE over HTTP. The database is a fake that answers the
// holder's check (app.my_infrastructure_permission) as the database would;
// `refuse` makes it throw a coded error. The sampler is the real one over a
// fake reading and a fake clock. All ids, numbers and times are invented.
const PATH = "/api/v1/infrastructure/metrics";
const TOKEN = "I".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const GRANTED = new Date("2026-12-10T09:00:00.000Z");
const T0 = Date.parse("2026-12-10T10:00:00.000Z");
const MINUTE = 60_000;

const statements: string[] = [];
let refuse: Error | undefined;
const withActor: WithActor = (token, work) => {
  expect(token).toBe(TOKEN);
  return work({
    query: async (text: string) => {
      statements.push(text);
      if (!text.includes("app.my_infrastructure_permission()")) {
        throw new Error(`unexpected statement: ${text}`);
      }
      if (refuse !== undefined) throw refuse;
      return { rows: [{ grantedAt: GRANTED }] } as never;
    },
  } as ActorTransaction);
};
const coded = (code: string) => Object.assign(new Error(code), { code });

let health: () => Promise<HealthReport>;
let readiness: () => Promise<{ capabilities: Record<string, string> }>;

let clock = T0;
let tick = 0;
const reading = (): HostReading => {
  tick += 1;
  return {
    cores: 4,
    coreLimit: 2,
    // 25 busy ticks of 100 between two readings: 25 %.
    cpuTicks: { busy: 1000 + tick * 25, total: 10_000 + tick * 100 },
    load1: 0.5,
    load5: 0.4,
    load15: 0.3,
    memoryTotalBytes: 8 * 1024 ** 3,
    memoryAvailableBytes: 5 * 1024 ** 3,
    memoryLimitBytes: 2 * 1024 ** 3,
    memoryCurrentBytes: 700 * 1024 ** 2,
    uptimeSeconds: 86_400,
    residentBytes: 150 * 1024 ** 2,
    diskTotalBytes: 64 * 1024 ** 3,
    diskUsedBytes: 20 * 1024 ** 3 + tick * 4096,
    // One reading a minute: 60 000 and 120 000 bytes more are 1000 and 2000 bytes a second.
    networkBytes: { received: tick * 60_000, sent: tick * 120_000 },
  };
};
const sampler = createHostSampler({
  read: async () => reading(),
  intervalMs: 15_000,
  capacity: 240,
  now: () => clock,
});

let server: Running;

beforeAll(async () => {
  // One sample every minute for 70 minutes, the newest at T0.
  for (let minute = 70; minute >= 0; minute -= 1) {
    clock = T0 - minute * MINUTE;
    await sampler.sampleNow();
  }
  clock = T0;
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    databases: createDatabases(),
    routes: [
      createInfrastructureMetricsRouteFor(
        { withActor },
        {
          health: () => health(),
          readiness: () => readiness(),
          sampler: { intervalMs: sampler.intervalMs, latest: sampler.latest, since: sampler.since },
          now: () => T0,
        },
      ),
    ],
  });
});
afterAll(async () => {
  await server.close();
});
beforeEach(() => {
  statements.length = 0;
  refuse = undefined;
  health = async () => ({ main: "ok", logs: "nedostupno", legal: "nije_konfigurirano" });
  readiness = async () => ({
    capabilities: { database: "ok", storage: "ok", signing: "nedostupno" },
  });
});

function get(query = "", headers: Record<string, string> = { cookie: COOKIE }) {
  return fetch(`http://127.0.0.1:${server.port}${PATH}${query}`, { headers });
}

type Body = {
  range: string;
  at: string;
  host: Record<string, unknown>;
  process: { uptimeSeconds: number; residentBytes: number | null };
  connections: Record<string, string>;
  series: { at: string; cpuBusyPercent: number | null; [key: string]: unknown }[];
  servers: Record<string, unknown>[];
  [key: string]: unknown;
};

it("gives the holder the numbers, the connections and the default 15 minutes of series", async () => {
  const response = await get();
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const body = (await response.json()) as Body;
  expect(Value.Check(infrastructureMetricsGet.responses[0]!.body!, body)).toBe(true);
  expect(body.permission).toBe("infrastructure");
  expect(body.range).toBe("15m");
  expect(body.sampleIntervalSeconds).toBe(15);
  expect(body.cluster).toEqual({ serversReporting: 1 });
  expect(body.host).toEqual({
    cores: 4,
    coreLimit: 2,
    cpuBusyPercent: 25,
    load1: 0.5,
    load5: 0.4,
    load15: 0.3,
    memoryTotalBytes: 8 * 1024 ** 3,
    memoryAvailableBytes: 5 * 1024 ** 3,
    memoryLimitBytes: 2 * 1024 ** 3,
    memoryUsedBytes: 700 * 1024 ** 2,
    uptimeSeconds: 86_400,
    diskTotalBytes: 64 * 1024 ** 3,
    diskUsedBytes: 20 * 1024 ** 3 + 71 * 4096,
    networkReceivedBytesPerSecond: 1000,
    networkSentBytesPerSecond: 2000,
  });
  expect(body.process.residentBytes).toBe(150 * 1024 ** 2);
  expect(body.connections).toEqual({
    mainDatabase: "ok",
    logsDatabase: "nedostupno",
    legalDatabase: "nije_konfigurirano",
    storage: "ok",
    signing: "nedostupno",
    queue: "nije_provjereno",
  });
  // Minutes 15 to 0 before T0, oldest first.
  expect(body.series).toHaveLength(16);
  expect(body.series[0]!.at).toBe("2026-12-10T09:45:00.000Z");
  expect(body.series.at(-1)!.at).toBe("2026-12-10T10:00:00.000Z");
  expect(statements).toHaveLength(1);
});

it("lists the one server that answers under its ordinal, with disk and network (SRV-INFRA-METRIKE-PROSIRENJE)", async () => {
  const body = (await (await get()).json()) as Body;
  expect(body.servers).toEqual([
    {
      ordinal: 1,
      uptimeSeconds: body.process.uptimeSeconds,
      residentBytes: 150 * 1024 ** 2,
      cpuBusyPercent: 25,
      load1: 0.5,
      memoryUsedBytes: 700 * 1024 ** 2,
      diskTotalBytes: 64 * 1024 ** 3,
      diskUsedBytes: 20 * 1024 ** 3 + 71 * 4096,
      networkReceivedBytesPerSecond: 1000,
      networkSentBytesPerSecond: 2000,
    },
  ]);
  expect(body.servers).toHaveLength(
    (body.cluster as { serversReporting: number }).serversReporting,
  );
  // Each point carries the disk and the network rates of its minute.
  for (const point of body.series) {
    expect(point.diskUsedBytes).toEqual(expect.any(Number));
    expect(point.networkReceivedBytesPerSecond).toBe(1000);
    expect(point.networkSentBytesPerSecond).toBe(2000);
  }
});

it("an answer whose server carries a name is outside the contract", () => {
  const schema = infrastructureMetricsGet.responses[0]!.body!;
  const answer = {
    permission: "infrastructure",
    at: "2026-12-10T10:00:00.000Z",
    range: "15m",
    sampleIntervalSeconds: 15,
    cluster: { serversReporting: 1 },
    servers: [
      {
        ordinal: 1,
        uptimeSeconds: 1,
        residentBytes: null,
        cpuBusyPercent: null,
        load1: null,
        memoryUsedBytes: null,
        diskTotalBytes: null,
        diskUsedBytes: null,
        networkReceivedBytesPerSecond: null,
        networkSentBytesPerSecond: null,
      },
    ],
    host: Object.fromEntries(
      [
        "cores",
        "coreLimit",
        "cpuBusyPercent",
        "load1",
        "load5",
        "load15",
        "memoryTotalBytes",
        "memoryAvailableBytes",
        "memoryLimitBytes",
        "memoryUsedBytes",
        "uptimeSeconds",
      ].map((key) => [key, null]),
    ),
    process: { uptimeSeconds: 1, residentBytes: null },
    connections: {
      mainDatabase: "ok",
      logsDatabase: "ok",
      legalDatabase: "ok",
      storage: "ok",
      signing: "ok",
      queue: "nije_provjereno",
    },
    series: [],
  };
  expect(Value.Check(schema, answer)).toBe(true);
  const named = structuredClone(answer);
  (named.servers[0] as Record<string, unknown>).host = "srv-1.example.invalid";
  expect(Value.Check(schema, named)).toBe(false);
  const zero = structuredClone(answer);
  zero.servers[0]!.ordinal = 0;
  expect(Value.Check(schema, zero)).toBe(false);
  const none = structuredClone(answer);
  none.servers = [];
  expect(Value.Check(schema, none)).toBe(false);
  // A 1.340 answer without the new fields stays valid.
  const older: Record<string, unknown> = { ...answer };
  delete older.servers;
  expect(Value.Check(schema, older)).toBe(true);
});

it.each([
  ["5m", 6],
  ["15m", 16],
  ["1h", 61],
])("the range %s gives its samples only", async (range, points) => {
  const response = await get(`?range=${range}`);
  expect(response.status).toBe(200);
  const body = (await response.json()) as Body;
  expect(body.range).toBe(range);
  expect(body.series).toHaveLength(points);
});

it("carries no host name, address or text of the system", async () => {
  const text = await (await get("?range=1h")).text();
  expect(text).not.toMatch(/localhost|127\.0\.0\.1|postgres|https?:|\/proc|\/sys|eth\d|"lo"/u);
});

it("refuses an account without a grant in force as 403 and reads nothing of the host", async () => {
  refuse = coded("ZD403");
  let asked = false;
  health = async () => {
    asked = true;
    return { main: "ok", logs: "ok", legal: "ok" };
  };
  const response = await get();
  expect(response.status).toBe(403);
  expect(((await response.json()) as { error: string }).error).toBe("forbidden");
  expect(asked).toBe(false);
});

it.each([
  ["ZD401", 401, "unauthorized"],
  ["ZD404", 503, "unavailable"],
  ["XX000", 503, "unavailable"],
])("the holder's check %s is %i", async (code, status, error) => {
  refuse = coded(code);
  const response = await get();
  expect(response.status).toBe(status);
  expect(((await response.json()) as { error: string }).error).toBe(error);
});

it.each([
  ["no cookie", "", {}, 401, "unauthorized"],
  ["a cross-site read", "", { cookie: COOKIE, "sec-fetch-site": "cross-site" }, 403, "forbidden"],
  ["another range", "?range=7d", { cookie: COOKIE }, 422, "invalid_input"],
  ["an empty range", "?range=", { cookie: COOKIE }, 422, "invalid_input"],
  ["a range twice", "?range=5m&range=1h", { cookie: COOKIE }, 422, "invalid_input"],
  ["another key", "?host=1", { cookie: COOKIE }, 422, "invalid_input"],
])("refuses %s before the database", async (_, query, headers, status, error) => {
  const response = await get(query, headers);
  expect(response.status).toBe(status);
  expect(((await response.json()) as { error: string }).error).toBe(error);
  expect(statements).toHaveLength(0);
});

it("reads the default range for an empty query", () => {
  expect(rangeOf("/api/v1/infrastructure/metrics")).toBe("15m");
  expect(rangeOf("/api/v1/infrastructure/metrics?")).toBe("15m");
  expect(rangeOf("/api/v1/infrastructure/metrics?range=1h")).toBe("1h");
  expect(rangeOf("/api/v1/infrastructure/metrics?range=constructor")).toBeUndefined();
});
