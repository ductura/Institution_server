// SRV-INFRA-METRIKE in the dev fake: the infrastructure view. Who passes is
// decided as in infrastructure-permission-routes.ts (a grant in memory on an
// institution administrator); the numbers are invented and fixed, the series
// one point every 15 seconds back from `now`, so a board has something to draw.
import type { Account } from "./state.ts";
import type { Handlers } from "./server.ts";

const RANGES = { "5m": 5, "15m": 15, "1h": 60 } as const;
const isEligible = (account: Account): boolean => account.roles.includes("institution_admin");
const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

export const INFRASTRUCTURE_METRICS_HANDLERS: Handlers = {
  "infrastructure.metrics.get": ({ state, account, header, query, now }) => {
    const site = header("sec-fetch-site");
    if (site !== undefined && site !== "same-origin") return { error: "forbidden" };
    if (account === null) return { error: "unauthorized" };
    const keys = Object.keys(query);
    const range = (query as { range?: string }).range ?? "15m";
    if (keys.some((key) => key !== "range") || !Object.hasOwn(RANGES, range)) {
      return { error: "invalid_input" };
    }
    if (!state.infrastructureGrants.has(account.id) || !isEligible(account)) {
      return { error: "forbidden" };
    }
    const minutes = RANGES[range as keyof typeof RANGES];
    const at = now.getTime();
    const series = Array.from({ length: minutes * 4 }, (_, i) => {
      const step = minutes * 4 - 1 - i;
      const wave = Math.sin(step / 7);
      return {
        at: new Date(at - step * 15_000).toISOString(),
        cpuBusyPercent: Math.round((30 + 20 * wave) * 100) / 100,
        load1: Math.round((0.6 + 0.3 * wave) * 100) / 100,
        memoryUsedBytes: Math.round(900 * MIB + 120 * MIB * wave),
        residentBytes: Math.round(180 * MIB + 20 * MIB * wave),
      };
    });
    const last = series.at(-1)!;
    return {
      status: 200,
      headers: { "cache-control": "no-store" },
      body: {
        permission: "infrastructure",
        at: now.toISOString(),
        range: range as keyof typeof RANGES,
        sampleIntervalSeconds: 15,
        cluster: { serversReporting: 1 },
        host: {
          cores: 4,
          coreLimit: 2,
          cpuBusyPercent: last.cpuBusyPercent,
          load1: last.load1,
          load5: 0.55,
          load15: 0.5,
          memoryTotalBytes: 8 * GIB,
          memoryAvailableBytes: 5 * GIB,
          memoryLimitBytes: 2 * GIB,
          memoryUsedBytes: last.memoryUsedBytes,
          uptimeSeconds: 864_000,
        },
        process: { uptimeSeconds: 3_600, residentBytes: last.residentBytes },
        connections: {
          mainDatabase: "ok",
          logsDatabase: "ok",
          legalDatabase: "nije_konfigurirano",
          storage: "ok",
          signing: "ok",
          queue: "nije_provjereno",
        },
        series,
      },
    };
  },
};
