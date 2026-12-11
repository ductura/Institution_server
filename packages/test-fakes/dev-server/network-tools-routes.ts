// MI-ALATI-SRV in the dev fake: the network engineer's tools and their trail.
// The institution's administrator has every tool the engineer has (DOPUNA
// Ductus#2064 c.7569305021); the fake has no network engineer account, so the
// administrators are the ones who run them here. A teacher, a student or an
// account without a role gets 403. A run is kept before its result, every tool finds everything in
// order, and no run names a person. All values are invented.
// OP-PRAVA-ALATI: as the server, a repair only for the administrator; the
// list says per tool whether the caller may run it (allowed).
import { randomUUID } from "node:crypto";

import type { Account } from "./state.ts";
import type { Handlers } from "./server.ts";

const TOOLS = [
  { tool: "connection_check", kind: "diagnostic", available: true },
  { tool: "cache_clear", kind: "repair", available: true },
  { tool: "stuck_job_restart", kind: "repair", available: false },
] as const;
/** As the server: at most 100 runs a list, at most 20 runs of an account a minute. */
const PAGE = 100;
const PER_MINUTE = 20;
const RUNNABLE = ["connection_check", "cache_clear"] as const;

const isEngineer = (account: Account): boolean => account.roles.includes("institution_admin");
/** A diagnostic for both, a repair for the administrator only. */
const mayRun = (account: Account, kind: "diagnostic" | "repair"): boolean =>
  kind === "diagnostic" || account.roles.includes("institution_admin");

export const NETWORK_TOOLS_HANDLERS: Handlers = {
  "support.network-tools.get": ({ state, account, header, query }) => {
    const site = header("sec-fetch-site");
    if (site !== undefined && site !== "same-origin") return { error: "forbidden" };
    if (account === null) return { error: "unauthorized" };
    if (!isEngineer(account)) return { error: "forbidden" };
    if (Object.keys(query).length > 0) return { error: "invalid_input" };
    const runs = [...state.networkToolRuns].reverse().map((run) => ({ ...run }));
    return {
      status: 200,
      body: {
        tools: TOOLS.map((tool) => ({ ...tool, allowed: mayRun(account, tool.kind) })),
        runs: runs.slice(0, PAGE),
        truncated: runs.length > PAGE,
      },
    };
  },
  "support.network-tool-runs.post": ({ state, account, params, now }) => {
    if (account === null) return { error: "unauthorized" };
    if (!isEngineer(account)) return { error: "forbidden" };
    const listed = TOOLS.find((entry) => entry.tool === params.tool);
    if (listed !== undefined && !mayRun(account, listed.kind)) return { error: "forbidden" };
    if (params.tool === "stuck_job_restart") return { error: "conflict" };
    const tool = RUNNABLE.find((name) => name === params.tool);
    if (tool === undefined) return { error: "not_found" };
    const minuteAgo = now.getTime() - 60_000;
    const recent = state.networkToolRuns.filter(
      (run) => run.actorId === account.id && Date.parse(run.startedAt) > minuteAgo,
    );
    if (recent.length >= PER_MINUTE) return { error: "too_many_attempts" };
    const at = now.toISOString();
    const run = {
      runId: randomUUID(),
      tool,
      actorId: account.id,
      startedAt: at,
      finishedAt: at,
      outcome: "completed" as const,
      resultCount: 0,
    };
    state.networkToolRuns.push(run);
    const result =
      tool === "connection_check"
        ? {
            tool,
            checks: (["main_database", "logs_database", "legal_database"] as const).map(
              (component) => ({ component, state: "ok" as const }),
            ),
            latencyMs: 3,
          }
        : { tool, cleared: [{ cache: "session_idle_limits" as const, entries: 0 }] };
    return { status: 200, body: { run: { ...run }, result } };
  },
};
