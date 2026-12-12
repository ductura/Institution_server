// MI-ALATI-SRV (Ductus#2064; Daniel 10. 12. 2026.): the network engineer's
// tools for diagnostics and repair.
//   GET  /api/v1/network-tools              support.network-tools.get, the
//       catalogue and the trail of the caller's institution.
//   POST /api/v1/network-tools/{tool}/runs  support.network-tool-runs.post,
//       one run after the caller's confirmation.
// Who may is the database's (a network engineer appointment in force, or a
// confirmed administrator of the institution, DOPUNA Ductus#2064
// c.7569305021): every
// run is recorded there before the tool runs (begin) and finished with its
// outcome (finish), so a tool never runs without a trail and a refused caller
// runs nothing. The tools touch only the server's own state: connection_check
// asks each database of the server for its health, cache_clear empties the
// caches of this web process. An answer outside the contract, or a throw, is
// 503 and the throw is reported. A finished run also goes to the log as
// operator.network_tool_run, never awaited.
// OP-PRAVA-ALATI (Design Studio 11. 12. 2026., ductura/.github#176): a
// diagnostic runs for the network engineer and the administrator, a repair
// only for the administrator. The list says per tool whether the caller may
// run it; the run refuses an engineer's repair with 403 before anything else,
// and the database refuses it again (app.network_tool_begin, ZD403).
import { Value } from "@sinclair/typebox/value";

import {
  NETWORK_TOOL_RUNS_PAGE,
  NETWORK_TOOLS,
  networkToolRunsPost,
  networkToolsGet,
  RUNNABLE_NETWORK_TOOLS,
} from "../../contracts/index.ts";
import {
  createDeviceLabelReader,
  createNetworkToolTrail,
  type DeviceLabelReader,
  type DatabaseHealth,
  type HealthReport,
  type NetworkToolActorRole,
  type NetworkToolId,
  type NetworkToolTrail,
  type WithActor,
} from "../../database/index.ts";
import type { ActionRecorder, LogWriter } from "../../log/index.ts";
import { liveSessionTokenFromCookie, recordActivity } from "../../session/index.ts";

import {
  INSTITUTION_BODY_TIMEOUT_MS,
  readInstitutionJson,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type Route,
  withDeviceLabel,
} from "../index.ts";

/** The longest a connection check waits for the databases, as the health route. */
export const CONNECTION_CHECK_DEADLINE_MS = 2_500;

const REFUSALS: ReadonlyMap<string, readonly [number, string]> = new Map([
  ["unauthenticated", [401, "unauthorized"]],
  ["forbidden", [403, "forbidden"]],
  ["not_found", [404, "not_found"]],
  ["invalid", [422, "invalid_input"]],
  ["rate_limited", [429, "too_many_attempts"]],
] as const);

const refusalOf = (status: string): readonly [number, string] =>
  REFUSALS.get(status) ?? [503, "unavailable"];

const LIST_BODY = networkToolsGet.responses[0]!.body!;
const RUN_BODY = networkToolRunsPost.responses[0]!.body!;
const RUN_INPUT = networkToolRunsPost.request.body!;

// Pairs, not object keys, so the snake_case names stay values (naming-convention).
const REPAIRS: ReadonlySet<string> = new Set(["cache_clear", "stuck_job_restart"]);
const kindOf = (tool: string): "diagnostic" | "repair" =>
  REPAIRS.has(tool) ? "repair" : "diagnostic";

const COMPONENTS = [
  ["main_database", "main"],
  ["logs_database", "logs"],
  ["legal_database", "legal"],
] as const;

const STATES: ReadonlyMap<DatabaseHealth, "ok" | "unreachable" | "not_configured"> = new Map([
  ["ok", "ok"],
  ["nedostupno", "unreachable"],
  ["nije_konfigurirano", "not_configured"],
] as const);

/** A cache of this process the clear empties: its name and how to empty it. */
export type ClearableCache = {
  readonly cache: "session_idle_limits";
  /** Empties the cache and gives how many entries it held. */
  readonly clear: () => number;
};

export type NetworkToolsOptions = {
  readonly trail: NetworkToolTrail;
  /** The state of each database (Databases.health). */
  readonly health: () => Promise<HealthReport>;
  readonly caches: readonly ClearableCache[];
  /** Session activity for an accepted run (session/recordActivity). */
  readonly recordActivity: (token: string) => Promise<unknown>;
  /** The log service; without it the routes answer but log nothing. */
  readonly log?: LogWriter;
  /**
   * KONZ-ZAPIS-SRV: the action record of the operator console
   * (public.action_record); without it nothing is recorded there.
   */
  readonly record?: ActionRecorder;
  /**
   * KONZ-UREDJAJ-TRAJNI-SRV: the device label stored on the session; without
   * it the record carries the label of the session token (v1).
   */
  readonly deviceLabel?: DeviceLabelReader;
  /** For tests: a monotonic clock in milliseconds, performance.now by default. */
  readonly monotonic?: () => number;
  /** For tests: the clock of the log record. */
  readonly now?: () => Date;
  /** For tests: a shorter body deadline and a shorter check deadline. */
  readonly timeoutMs?: number;
  readonly checkDeadlineMs?: number;
};

const isRunnable = (tool: string): tool is NetworkToolId =>
  (RUNNABLE_NETWORK_TOOLS as readonly string[]).includes(tool);

/** OP-PRAVA-ALATI: a diagnostic for both roles, a repair for the administrator only. */
const mayRun = (role: NetworkToolActorRole, tool: string): boolean =>
  kindOf(tool) === "diagnostic" || role === "institution_admin";

function listRoute({ trail }: NetworkToolsOptions): Route {
  return {
    contract: networkToolsGet,
    async handle(request, response) {
      const site = request.headersDistinct["sec-fetch-site"];
      if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
        return sendProblem(response, 403, "forbidden");
      }
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const target = request.url ?? "";
      const queryAt = target.indexOf("?");
      if (queryAt >= 0 && new URLSearchParams(target.slice(queryAt + 1)).size > 0) {
        return sendProblem(response, 422, "invalid_input");
      }
      try {
        const result = await trail.list(token, NETWORK_TOOL_RUNS_PAGE);
        if (result.status !== "ok") {
          const [status, code] = refusalOf(result.status);
          return sendProblem(response, status, code);
        }
        const answer = {
          tools: NETWORK_TOOLS.map((tool) => ({
            tool,
            kind: kindOf(tool),
            available: isRunnable(tool),
            allowed: mayRun(result.actorRole, tool),
          })),
          runs: result.runs,
          truncated: result.truncated,
        };
        if (Value.Check(LIST_BODY, answer)) return sendJson(response, 200, answer);
        reportServerError(
          "route",
          new Error("answer outside the contract"),
          requestIdOf(response),
          networkToolsGet.id,
        );
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), networkToolsGet.id);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };
}

type ToolResult =
  | {
      readonly tool: "connection_check";
      readonly checks: { component: string; state: string }[];
      readonly latencyMs: number;
    }
  | {
      readonly tool: "cache_clear";
      readonly cleared: { cache: string; entries: number }[];
    };

/** Runs one tool; throws when it cannot finish. The count is what the trail keeps. */
async function runTool(
  tool: NetworkToolId,
  options: NetworkToolsOptions,
): Promise<{ result: ToolResult; count: number }> {
  if (tool === "cache_clear") {
    const cleared = options.caches.map(({ cache, clear }) => ({ cache, entries: clear() }));
    return {
      result: { tool, cleared },
      count: cleared.reduce((sum, entry) => sum + entry.entries, 0),
    };
  }
  const monotonic = options.monotonic ?? (() => performance.now());
  const deadlineMs = options.checkDeadlineMs ?? CONNECTION_CHECK_DEADLINE_MS;
  const started = monotonic();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), deadlineMs);
  });
  // A check that does not answer in time counts as unreachable, never as a hang.
  const report = await Promise.race([options.health().catch(() => undefined), timeout]).finally(
    () => clearTimeout(timer),
  );
  const latencyMs = Math.min(60_000, Math.max(0, Math.round(monotonic() - started)));
  const checks = COMPONENTS.map(([component, name]) => ({
    component,
    state: (report === undefined ? undefined : STATES.get(report[name])) ?? "unreachable",
  }));
  return {
    result: { tool, checks, latencyMs },
    count: checks.filter((check) => check.state === "unreachable").length,
  };
}

function runRoute(options: NetworkToolsOptions): Route {
  const timeoutMs = options.timeoutMs ?? INSTITUTION_BODY_TIMEOUT_MS;
  const now = options.now ?? (() => new Date());
  return {
    contract: networkToolRunsPost,
    async handle(request, response, params) {
      const read = await readInstitutionJson(
        request,
        response,
        [],
        networkToolRunsPost.request.maxBodyBytes!,
        timeoutMs,
      );
      if (read === null) return;
      if (!Value.Check(RUN_INPUT, read.value)) return sendProblem(response, 422, "invalid_input");
      const tool = params?.tool ?? "";
      try {
        // Who may is asked first, so an account that may not run tools learns
        // nothing about the catalogue: the trail refuses it before any tool,
        // and says in which role the caller runs one.
        const listed = await options.trail.list(read.token, 1);
        if (listed.status !== "ok") {
          const [status, code] = refusalOf(listed.status);
          return sendProblem(response, status, code);
        }
        if (!(NETWORK_TOOLS as readonly string[]).includes(tool)) {
          return sendProblem(response, 404, "not_found");
        }
        // OP-PRAVA-ALATI: an engineer's repair, runnable or not, is refused and
        // records nothing.
        if (!mayRun(listed.actorRole, tool)) return sendProblem(response, 403, "forbidden");
        if (!isRunnable(tool)) return sendProblem(response, 409, "conflict");
        const begun = await options.trail.begin(read.token, tool);
        if (begun.status !== "ok") {
          const [status, code] = refusalOf(begun.status);
          return sendProblem(response, status, code);
        }
        let ran: Awaited<ReturnType<typeof runTool>> | undefined;
        try {
          ran = await runTool(tool, options);
        } catch (error) {
          reportServerError("route", error, requestIdOf(response), networkToolRunsPost.id);
        }
        const outcome = ran === undefined ? "failed" : "completed";
        const count = ran === undefined ? null : ran.count;
        const finished = await options.trail.finish(read.token, begun.runId, outcome, count);
        if (finished.status !== "ok" || ran === undefined) {
          return sendProblem(response, 503, "unavailable");
        }
        const answer = {
          run: {
            runId: begun.runId,
            tool,
            actorId: begun.actorId,
            startedAt: begun.startedAt,
            finishedAt: finished.finishedAt,
            outcome,
            resultCount: count,
          },
          result: ran.result,
        };
        if (Value.Check(RUN_BODY, answer)) {
          sendJson(response, 200, answer);
          void options.recordActivity(read.token).catch(() => undefined);
          // The run as one action record: who ran it, in which role, the run.
          const recordAction = options.record;
          const requestId = requestIdOf(response);
          // KONZ-UREDJAJ-TRAJNI-SRV: from where, the device as the server labelled it.
          if (recordAction !== undefined) {
            withDeviceLabel(
              options.deviceLabel,
              read.token,
              (label) =>
                recordAction({
                  actorKind: "account",
                  actorId: begun.actorId,
                  actorRole: begun.actorRole,
                  action: "network_tool_run",
                  subjectKind: "network_tool_run",
                  subjectId: begun.runId,
                  requestId,
                  deviceLabel: label,
                }),
              recordAction,
            );
          }
          if (options.log !== undefined) {
            const log = options.log;
            const record = {
              time: now().toISOString(),
              event: "operator.network_tool_run",
              requestId: requestIdOf(response),
              accountKind: begun.actorRole,
              fields: {
                tool,
                outcome,
                institutionId: begun.institutionId,
                userId: begun.actorId,
                runId: begun.runId,
                resultCount: count,
              },
            };
            void Promise.resolve()
              .then(() => log(record))
              .catch(() => undefined);
          }
          return;
        }
        reportServerError(
          "route",
          new Error("answer outside the contract"),
          requestIdOf(response),
          networkToolRunsPost.id,
        );
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), networkToolRunsPost.id);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };
}

/** Both routes over one trail; tests pass a fake trail, health and caches. */
export function createNetworkToolsRoutes(options: NetworkToolsOptions): Route[] {
  return [listRoute(options), runRoute(options)];
}

/** Both routes over main's application withActor; server/server.ts mounts them. */
export function createNetworkToolsRoutesFor(
  main: { withActor: WithActor },
  options: Omit<NetworkToolsOptions, "trail" | "recordActivity">,
): Route[] {
  return createNetworkToolsRoutes({
    deviceLabel: createDeviceLabelReader(main.withActor),
    ...options,
    trail: createNetworkToolTrail(main.withActor),
    recordActivity: (token) => recordActivity(token, main.withActor),
  });
}
