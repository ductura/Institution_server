// SRV-INFRA-METRIKE (Ductus#2064; Daniel 10. 12. 2026.): the infrastructure
// view, one read-only route.
//   GET /api/v1/infrastructure/metrics[?range=5m|15m|1h]
// Only an account with a grant of the permission infrastructure in force
// passes: the same check as infrastructure.permission.get
// (app.my_infrastructure_permission, SRV-DOPUSTENJE-INFRA). The numbers come
// from the host sampler of this process (server/metrics), the connection
// states from the databases' health and the readiness check; the answer
// carries only numbers and closed words, never a host, an address or a text
// of an error. An answer outside the contract, or a throw, is 503 and the
// throw is reported.
//
// SRV-INFRA-METRIKE-PROSIRENJE (Design Studio 11. 12. 2026.): the host and
// every point of the series also carry the disk and the network (bytes per
// second), and `servers` lists each server reporting under its ordinal from
// 1: today one entry, the process that answers. No name, address or host.
import { Value } from "@sinclair/typebox/value";

import {
  INFRASTRUCTURE_DEFAULT_RANGE,
  INFRASTRUCTURE_PERMISSION,
  INFRASTRUCTURE_RANGE_MS,
  INFRASTRUCTURE_RANGES,
  INFRASTRUCTURE_SAMPLE_INTERVAL_MS,
  INFRASTRUCTURE_SERIES_MAX,
  infrastructureMetricsGet,
  type InfrastructureConnections,
  type InfrastructureRange,
} from "../../contracts/index.ts";
import {
  createInfrastructurePermissions,
  type HealthReport,
  type InfrastructurePermissions,
  type WithActor,
} from "../../database/index.ts";
import {
  createHostSampler,
  readHost,
  type HostSample,
  type HostSampler,
} from "../../metrics/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import { reportServerError, requestIdOf, sendJson, sendProblem, type Route } from "../index.ts";

import { createConnectionsReader, type ReadinessCapabilities } from "./connections.ts";

export {
  CONNECTIONS_DEADLINE_MS,
  CONNECTIONS_REUSE_MS,
  createConnectionsReader,
} from "./connections.ts";

export type InfrastructureMetricsOptions = {
  /** The holder's check of the permission infrastructure. */
  readonly permissions: Pick<InfrastructurePermissions, "mine">;
  /** The samples of this process; without one the numbers are null and the series empty. */
  readonly sampler?: Pick<HostSampler, "intervalMs" | "latest" | "since">;
  /** The state of each connection; never rejects. */
  readonly connections: () => Promise<InfrastructureConnections>;
  /** For tests: the wall clock of the answer. */
  readonly now?: () => number;
  /** For tests: how long this process runs, in ms (performance.now by default). */
  readonly processUptimeMs?: () => number;
};

const RANGES: ReadonlySet<string> = new Set(INFRASTRUCTURE_RANGES);

/** Only a same-origin read (or none, from a client that sends no header) passes. */
function crossSite(request: Parameters<Route["handle"]>[0]): boolean {
  const site = request.headersDistinct["sec-fetch-site"];
  return site !== undefined && (site.length !== 1 || site[0] !== "same-origin");
}

/** The range of the query: none is the default; any other key, a repeat or another value is undefined. */
export function rangeOf(target: string): InfrastructureRange | undefined {
  const queryAt = target.indexOf("?");
  if (queryAt < 0) return INFRASTRUCTURE_DEFAULT_RANGE;
  const query = new URLSearchParams(target.slice(queryAt + 1));
  const keys = [...query.keys()];
  if (keys.length === 0) return INFRASTRUCTURE_DEFAULT_RANGE;
  if (keys.length !== 1 || keys[0] !== "range") return undefined;
  const range = query.get("range") ?? "";
  return RANGES.has(range) ? (range as InfrastructureRange) : undefined;
}

const iso = (ms: number): string => new Date(ms).toISOString();

function hostOf(sample: HostSample | null) {
  return {
    cores: sample?.cores ?? null,
    coreLimit: sample?.coreLimit ?? null,
    cpuBusyPercent: sample?.cpuBusyPercent ?? null,
    load1: sample?.load1 ?? null,
    load5: sample?.load5 ?? null,
    load15: sample?.load15 ?? null,
    memoryTotalBytes: sample?.memoryTotalBytes ?? null,
    memoryAvailableBytes: sample?.memoryAvailableBytes ?? null,
    memoryLimitBytes: sample?.memoryLimitBytes ?? null,
    memoryUsedBytes: sample?.memoryUsedBytes ?? null,
    uptimeSeconds: sample?.uptimeSeconds ?? null,
    diskTotalBytes: sample?.diskTotalBytes ?? null,
    diskUsedBytes: sample?.diskUsedBytes ?? null,
    networkReceivedBytesPerSecond: sample?.networkReceivedBytesPerSecond ?? null,
    networkSentBytesPerSecond: sample?.networkSentBytesPerSecond ?? null,
  };
}

/** The numbers of the one server that answers, under the neutral label 1. */
function thisServer(sample: HostSample | null, uptimeSeconds: number) {
  return {
    ordinal: 1,
    uptimeSeconds,
    residentBytes: sample?.residentBytes ?? null,
    cpuBusyPercent: sample?.cpuBusyPercent ?? null,
    load1: sample?.load1 ?? null,
    memoryUsedBytes: sample?.memoryUsedBytes ?? null,
    diskTotalBytes: sample?.diskTotalBytes ?? null,
    diskUsedBytes: sample?.diskUsedBytes ?? null,
    networkReceivedBytesPerSecond: sample?.networkReceivedBytesPerSecond ?? null,
    networkSentBytesPerSecond: sample?.networkSentBytesPerSecond ?? null,
  };
}

/** The route over a holder's check, a sampler and a connection read; tests pass fakes. */
export function createInfrastructureMetricsRoute(options: InfrastructureMetricsOptions): Route {
  const contract = infrastructureMetricsGet;
  const now = options.now ?? (() => Date.now());
  const processUptimeMs = options.processUptimeMs ?? (() => performance.now());
  return {
    contract,
    async handle(request, response) {
      if (crossSite(request)) return sendProblem(response, 403, "forbidden");
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const range = rangeOf(request.url ?? "");
      if (range === undefined) return sendProblem(response, 422, "invalid_input");
      try {
        const held = await options.permissions.mine(token);
        if (held.status !== "ok") {
          // The view knows only 401 and 403 from the check; anything else is 503.
          if (held.status === "unauthenticated") {
            return sendProblem(response, 401, "unauthorized");
          }
          if (held.status === "forbidden") return sendProblem(response, 403, "forbidden");
          return sendProblem(response, 503, "unavailable");
        }
        const connections = await options.connections();
        const at = now();
        const sampler = options.sampler;
        const latest = sampler?.latest() ?? null;
        const series = (sampler?.since(at - INFRASTRUCTURE_RANGE_MS[range]) ?? [])
          .filter((sample) => sample.at <= at)
          .map((sample) => ({
            at: iso(sample.at),
            cpuBusyPercent: sample.cpuBusyPercent,
            load1: sample.load1,
            memoryUsedBytes: sample.memoryUsedBytes,
            residentBytes: sample.residentBytes,
            diskUsedBytes: sample.diskUsedBytes,
            networkReceivedBytesPerSecond: sample.networkReceivedBytesPerSecond,
            networkSentBytesPerSecond: sample.networkSentBytesPerSecond,
          }));
        const uptimeSeconds = Math.max(0, Math.floor(processUptimeMs() / 1000));
        const body = {
          permission: INFRASTRUCTURE_PERMISSION,
          at: iso(at),
          range,
          sampleIntervalSeconds: Math.max(1, Math.round((sampler?.intervalMs ?? 15_000) / 1000)),
          cluster: { serversReporting: 1 },
          servers: [thisServer(latest, uptimeSeconds)],
          host: hostOf(latest),
          process: {
            uptimeSeconds,
            residentBytes: latest?.residentBytes ?? null,
          },
          connections,
          series,
        };
        if (Value.Check(contract.responses[0]!.body!, body)) {
          sendJson(response, 200, body);
          return;
        }
        reportServerError(
          "route",
          new Error("answer outside the contract"),
          requestIdOf(response),
          contract.id,
        );
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };
}

export type InfrastructureMetricsSources = {
  /** The registry's health of the databases. */
  readonly health: () => Promise<HealthReport>;
  /** The readiness check of the entry point (storage, signing). */
  readonly readiness?: () => Promise<ReadinessCapabilities>;
  /** The host sampler of this process; server/server.ts starts it. */
  readonly sampler?: Pick<HostSampler, "intervalMs" | "latest" | "since">;
  /** For tests: the wall clock of the answer. */
  readonly now?: () => number;
};

/** The route over main's application withActor; server/server.ts mounts it. */
export function createInfrastructureMetricsRouteFor(
  main: { withActor: WithActor },
  sources: InfrastructureMetricsSources,
): Route {
  return createInfrastructureMetricsRoute({
    permissions: createInfrastructurePermissions(main.withActor),
    connections: createConnectionsReader({
      health: sources.health,
      ...(sources.readiness === undefined ? {} : { readiness: sources.readiness }),
    }),
    ...(sources.sampler === undefined ? {} : { sampler: sources.sampler }),
    ...(sources.now === undefined ? {} : { now: sources.now }),
  });
}

/**
 * The host sampler of the web process: one reading of /proc and the cgroup
 * every 15 seconds, the newest hour kept. server/server.ts starts it; its
 * timer never keeps the process alive.
 */
export function createInfrastructureHostSampler(): HostSampler {
  return createHostSampler({
    read: () => readHost(),
    intervalMs: INFRASTRUCTURE_SAMPLE_INTERVAL_MS,
    capacity: INFRASTRUCTURE_SERIES_MAX,
  });
}
