import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

// MI-ALATI-SRV (Ductus#2064; Daniel 10. 12. 2026.): the network engineer's
// tools for diagnostics and repair (migration 20261221820000_network_tools.sql).
// A tool is a safe procedure the server runs itself; it reads no work,
// submission, evidence or person. Only an account with a network engineer
// appointment in force in its own institution, or a confirmed administrator of
// it (DOPUNA Ductus#2064 c.7569305021), lists or runs a tool, decided by the
// database on every call; every run is recorded before the tool runs and
// finished with its outcome, and the trail names only internal ids, never a
// name or an e-mail.
//
// OP-PRAVA-ALATI (Design Studio 11. 12. 2026., ductura/.github#176
// "Odluka o ovlastima"): a diagnostic tool (reads, changes nothing) runs for
// both, a repair (changes state) only for the administrator; the network
// engineer's run of a repair is 403 and records nothing, and a completed repair
// is in the administrators' action log in the database. Each tool of the list
// says whether the caller may run it (`allowed`, optional so the contract only
// grows); the summaries keep their text, as contracts:breaking compares them.

/** The most runs one answer of the list carries, newest first; `truncated` says more exist. */
export const NETWORK_TOOL_RUNS_PAGE = 100;

/** Every tool of the catalogue, in the order the list gives them. */
export const NETWORK_TOOLS = ["connection_check", "cache_clear", "stuck_job_restart"] as const;
/** The tools the server can run; the others are listed as unavailable (409 on a run). */
export const RUNNABLE_NETWORK_TOOLS = ["connection_check", "cache_clear"] as const;
/** What a connection check asks: each database of the server, apart. */
export const NETWORK_CHECK_COMPONENTS = [
  "main_database",
  "logs_database",
  "legal_database",
] as const;
/** The caches of the web process a clear empties. */
export const NETWORK_CACHES = ["session_idle_limits"] as const;

const literals = <T extends string>(values: readonly T[]) =>
  Type.Union(values.map((value) => Type.Literal(value)));

/** Date.toISOString of a finite instant. */
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });
const Uuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});

export const NetworkTool = closed({
  tool: literals(NETWORK_TOOLS),
  /** diagnostic reads the state; repair changes something of the server's own. */
  kind: literals(["diagnostic", "repair"] as const),
  /** false: the server has no safe procedure for it yet; a run is 409. */
  available: Type.Boolean(),
  /**
   * OP-PRAVA-ALATI: whether the caller's role may run it: a diagnostic for the
   * network engineer and the administrator, a repair for the administrator
   * only (the engineer's run is 403). A client shows a repair it may not run
   * as read only. Always sent by this server.
   */
  allowed: Type.Optional(Type.Boolean()),
});

export const NetworkToolRun = closed({
  runId: Uuid,
  tool: literals(RUNNABLE_NETWORK_TOOLS),
  /** The internal id of the account that ran it; never a name. */
  actorId: Uuid,
  startedAt: Instant,
  /** null while the run has not finished (or the server stopped during it). */
  finishedAt: Type.Union([Instant, Type.Null()]),
  outcome: Type.Union([literals(["completed", "failed"] as const), Type.Null()]),
  /**
   * The run's number: unreachable databases for connection_check, entries
   * emptied for cache_clear; null until finished or when it failed.
   */
  resultCount: Type.Union([Type.Integer({ minimum: 0, maximum: 1_000_000_000 }), Type.Null()]),
});

export const networkToolsGet = defineRoute({
  id: "support.network-tools.get",
  method: "GET",
  path: "/api/v1/network-tools",
  inventory: "app/api/network-tools/route.ts",
  access: "signed_in",
  summary:
    "The network engineer's tools and their trail: the catalogue (connection_check, cache_clear, stuck_job_restart, each with its kind and whether the server can run it) and the runs of the caller's institution, newest first, at most 100 (truncated says more exist). A run has its id, the tool, the internal id of the account that ran it, its times, its outcome and one number, never a name. Only an account with a network engineer appointment in force, or a confirmed administrator of the institution, reads it; any other account is 403.",
  request: { query: Type.Object({}, { maxProperties: 0 }) },
  responses: [
    {
      status: 200,
      description: "the catalogue and the trail, possibly without runs",
      body: closed({
        tools: Type.Array(NetworkTool, {
          minItems: NETWORK_TOOLS.length,
          maxItems: NETWORK_TOOLS.length,
        }),
        runs: Type.Array(NetworkToolRun, { maxItems: NETWORK_TOOL_RUNS_PAGE }),
        truncated: Type.Boolean(),
      }),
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

const ConnectionCheckResult = closed({
  tool: Type.Literal("connection_check"),
  checks: Type.Array(
    closed({
      component: literals(NETWORK_CHECK_COMPONENTS),
      state: literals(["ok", "unreachable", "not_configured"] as const),
    }),
    { minItems: NETWORK_CHECK_COMPONENTS.length, maxItems: NETWORK_CHECK_COMPONENTS.length },
  ),
  /** How long the whole check took, in milliseconds. */
  latencyMs: Type.Integer({ minimum: 0, maximum: 60_000 }),
});

const CacheClearResult = closed({
  tool: Type.Literal("cache_clear"),
  cleared: Type.Array(
    closed({
      cache: literals(NETWORK_CACHES),
      entries: Type.Integer({ minimum: 0, maximum: 1_000_000_000 }),
    }),
    { minItems: NETWORK_CACHES.length, maxItems: NETWORK_CACHES.length },
  ),
});

export const networkToolRunsPost = defineRoute({
  id: "support.network-tool-runs.post",
  method: "POST",
  path: "/api/v1/network-tools/{tool}/runs",
  inventory: "app/api/network-tools/[tool]/runs/route.ts",
  access: "signed_in",
  summary:
    'Runs one tool after the caller confirmed it: exactly {"confirm": true}, at most 64 bytes, sent as application/json. The run is recorded before the tool runs and finished with its outcome, so every run is in the trail. connection_check asks each database of the server (main, logs, legal) and gives its state and how long the check took; cache_clear empties the caches of the web process that answered (the idle limits of sessions, read again on the next request) and gives how many entries it emptied. Neither reads or changes a work, a submission, evidence or a person. Only an account with a network engineer appointment in force, or a confirmed administrator of the institution, runs a tool; any other account is 403. An unknown tool is 404; a tool the server cannot run (stuck_job_restart) is 409 and records nothing; more than 20 runs of the account in a minute is 429; a body other than the confirmation is 422. A tool that fails is recorded as failed and answered 503.',
  request: {
    params: closed({ tool: Type.String({ minLength: 1, maxLength: 64 }) }),
    contentType: "application/json",
    maxBodyBytes: 64,
    body: closed({ confirm: Type.Literal(true) }),
  },
  responses: [
    {
      status: 200,
      description: "the finished run and what the tool found or did",
      body: closed({
        run: NetworkToolRun,
        result: Type.Union([ConnectionCheckResult, CacheClearResult]),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(409, "conflict"),
    error(429, "too_many_attempts"),
    error(503, "unavailable"),
  ],
});

export const networkToolsRoutes = [networkToolsGet, networkToolRunsPost] as const;
