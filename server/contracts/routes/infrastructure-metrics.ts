import { Type, type Static } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { INFRASTRUCTURE_PERMISSION } from "./infrastructure-permission.ts";

// SRV-INFRA-METRIKE (Ductus#2064 c.7602496949; Daniel 10. 12. 2026., „Sve
// funkcije sada”): the read-only view of the infrastructure for the network
// engineer, behind the permission "infrastructure" (SRV-DOPUSTENJE-INFRA),
// never a role. One answer carries the servers reporting, the cores and the
// memory of the host and of its container, the load, how long host and
// process run, the state of the connections (databases, storage, signing,
// job queue) and a time series of the chosen range for the charts of the
// Grafana-type board (DIZ-INFRA).
//
// Only numbers and closed words: never a host name, an address, a port, a
// connection string, a user, a secret, an environment value or an error text.
// It names no work, submission, evidence or person (C-23).
//
// SRV-INFRA-METRIKE-PROSIRENJE (Design Studio 11. 12. 2026., plan
// OPERATER-EKRANI.md §3.1): the disk (total and used bytes of the server's
// file system), the network (received and sent bytes per second, now and in
// the series) and the numbers of each server under a neutral label, its
// ordinal from 1 (never a name, an address or a host). Every new field is
// optional, so the change stays additive for clients of 1.x; this server
// always sends them.

/** The ranges of the time series, newest last; 15m when the query names none. */
export const INFRASTRUCTURE_RANGES = ["5m", "15m", "1h"] as const;
export type InfrastructureRange = (typeof INFRASTRUCTURE_RANGES)[number];
export const INFRASTRUCTURE_DEFAULT_RANGE: InfrastructureRange = "15m";
/** The length of each range in milliseconds. */
export const INFRASTRUCTURE_RANGE_MS: Readonly<Record<InfrastructureRange, number>> = {
  "5m": 5 * 60_000,
  "15m": 15 * 60_000,
  "1h": 60 * 60_000,
};
/** One sample every 15 seconds; the longest range is then at most 240 points. */
export const INFRASTRUCTURE_SAMPLE_INTERVAL_MS = 15_000;
export const INFRASTRUCTURE_SERIES_MAX =
  INFRASTRUCTURE_RANGE_MS["1h"] / INFRASTRUCTURE_SAMPLE_INTERVAL_MS;

/**
 * The state of one connection: the words of CapabilityStatus (platform.ts)
 * and nije_provjereno for one this server does not check.
 */
export const INFRASTRUCTURE_CONNECTION_STATES = [
  "ok",
  "nedostupno",
  "nije_konfigurirano",
  "nije_provjereno",
] as const;
export type InfrastructureConnectionState = (typeof INFRASTRUCTURE_CONNECTION_STATES)[number];

const literals = <T extends string>(values: readonly T[]) =>
  Type.Union(values.map((value) => Type.Literal(value)));
const nullable = <T extends Parameters<typeof Type.Union>[0][number]>(schema: T) =>
  Type.Union([schema, Type.Null()]);

/** Date.toISOString of a finite instant. */
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });
const Bytes = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const Seconds = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const Percent = Type.Number({ minimum: 0, maximum: 100 });
const Load = Type.Number({ minimum: 0, maximum: 1_000_000 });
const BytesPerSecond = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const Connection = literals(INFRASTRUCTURE_CONNECTION_STATES);

/** One point of the time series; a value this server could not read is null. */
export const InfrastructurePoint = closed({
  at: Instant,
  /** Share of the host's processor time that was busy since the sample before. */
  cpuBusyPercent: nullable(Percent),
  /** The host's load average over one minute. */
  load1: nullable(Load),
  /** Memory in use: the container's when it has a limit, else the host's. */
  memoryUsedBytes: nullable(Bytes),
  /** Memory resident in the server process. */
  residentBytes: nullable(Bytes),
  /** Bytes in use on the server's file system. */
  diskUsedBytes: Type.Optional(nullable(Bytes)),
  /** Bytes received per second over the network since the sample before (loopback not counted). */
  networkReceivedBytesPerSecond: Type.Optional(nullable(BytesPerSecond)),
  /** Bytes sent per second over the network since the sample before (loopback not counted). */
  networkSentBytesPerSecond: Type.Optional(nullable(BytesPerSecond)),
});
export type InfrastructurePoint = Static<typeof InfrastructurePoint>;

export const InfrastructureHost = closed({
  /** Logical processors the host shows. */
  cores: nullable(Type.Integer({ minimum: 1, maximum: 65_536 })),
  /** The container's processor quota in cores (cgroup cpu.max); null without a quota. */
  coreLimit: nullable(Type.Number({ minimum: 0, maximum: 65_536 })),
  cpuBusyPercent: nullable(Percent),
  load1: nullable(Load),
  load5: nullable(Load),
  load15: nullable(Load),
  memoryTotalBytes: nullable(Bytes),
  memoryAvailableBytes: nullable(Bytes),
  /** The container's memory limit (cgroup memory.max); null without a limit. */
  memoryLimitBytes: nullable(Bytes),
  memoryUsedBytes: nullable(Bytes),
  uptimeSeconds: nullable(Seconds),
  /** Size of the server's file system in bytes. */
  diskTotalBytes: Type.Optional(nullable(Bytes)),
  /** Bytes in use on the server's file system. */
  diskUsedBytes: Type.Optional(nullable(Bytes)),
  networkReceivedBytesPerSecond: Type.Optional(nullable(BytesPerSecond)),
  networkSentBytesPerSecond: Type.Optional(nullable(BytesPerSecond)),
});
export type InfrastructureHost = Static<typeof InfrastructureHost>;

/** The most servers one answer lists; the same bound as serversReporting. */
export const INFRASTRUCTURE_SERVERS_MAX = 1024;

/**
 * The numbers of one server under its neutral label: the ordinal, from 1 in
 * the order of the answer. Never a name, an address, a host or a port.
 */
export const InfrastructureServer = closed({
  ordinal: Type.Integer({ minimum: 1, maximum: INFRASTRUCTURE_SERVERS_MAX }),
  uptimeSeconds: Seconds,
  residentBytes: nullable(Bytes),
  cpuBusyPercent: nullable(Percent),
  load1: nullable(Load),
  memoryUsedBytes: nullable(Bytes),
  diskTotalBytes: nullable(Bytes),
  diskUsedBytes: nullable(Bytes),
  networkReceivedBytesPerSecond: nullable(BytesPerSecond),
  networkSentBytesPerSecond: nullable(BytesPerSecond),
});
export type InfrastructureServer = Static<typeof InfrastructureServer>;

export const InfrastructureConnections = closed({
  mainDatabase: Connection,
  logsDatabase: Connection,
  legalDatabase: Connection,
  storage: Connection,
  signing: Connection,
  queue: Connection,
});
export type InfrastructureConnections = Static<typeof InfrastructureConnections>;

export const InfrastructureMetrics = closed({
  permission: Type.Literal(INFRASTRUCTURE_PERMISSION),
  /** When this answer was made. */
  at: Instant,
  range: literals(INFRASTRUCTURE_RANGES),
  sampleIntervalSeconds: Type.Integer({ minimum: 1, maximum: 3600 }),
  cluster: closed({
    /** Server processes whose numbers this answer carries; today always the one that answers. */
    serversReporting: Type.Integer({ minimum: 1, maximum: INFRASTRUCTURE_SERVERS_MAX }),
  }),
  /** One entry per server reporting, ordinals 1 to serversReporting in order. */
  servers: Type.Optional(
    Type.Array(InfrastructureServer, { minItems: 1, maxItems: INFRASTRUCTURE_SERVERS_MAX }),
  ),
  host: InfrastructureHost,
  process: closed({
    uptimeSeconds: Seconds,
    residentBytes: nullable(Bytes),
  }),
  connections: InfrastructureConnections,
  /** Oldest first, within the range; empty until the first sample. */
  series: Type.Array(InfrastructurePoint, { maxItems: INFRASTRUCTURE_SERIES_MAX }),
});
export type InfrastructureMetrics = Static<typeof InfrastructureMetrics>;

export const infrastructureMetricsGet = defineRoute({
  id: "infrastructure.metrics.get",
  method: "GET",
  path: "/api/v1/infrastructure/metrics",
  inventory: "app/api/infrastructure/metrics/route.ts",
  access: "signed_in",
  summary:
    "The infrastructure view, read only: the servers reporting (the one that answers), the host's cores, load, memory and uptime and its container's quota and limit, the server process's uptime and resident memory, the state of each connection (main, logs and legal databases, storage, signing, job queue), in the words of the readiness check and one more for a connection this server does not check (the job queue, which only the worker opens) and a time series of the range (5m, 15m or 1h, default 15m; one point every 15 seconds, oldest first). A number the server could not read is null. Only numbers and closed words: never a host name, an address, a port, a user, a secret or an error text. Only an account with a grant of the permission infrastructure in force, as infrastructure.permission.get checks it, gets 200; any other account is 403. Without a live session 401; a cross-site read 403; another query parameter or range 422.",
  request: {
    query: closed({ range: Type.Optional(literals(INFRASTRUCTURE_RANGES)) }),
  },
  responses: [
    {
      status: 200,
      description: "the numbers of the infrastructure now and over the range",
      body: InfrastructureMetrics,
      headers: ["cache-control"],
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const infrastructureMetricsRoutes = [infrastructureMetricsGet] as const;
