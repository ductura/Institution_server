// ARH-D1 (plan ARHITEKTURA-ULOGA, ductura/.github#232; D-297): the handlers of the institution
// administrator's appointments, exactly as their contracts stand (institution.appointments.get,
// institution.admin-appointment.post, institution.network-engineer-appointment.post,
// institution.network-engineer-revocation.post).
//
// The list is the access list (server/database/access-list) narrowed to administrators and network
// engineers, with the edge of institution.access-list.get, recorded once as log_read.
//
// The mutations have the edge of the teacher role routes: the session cookie (401), the path id a
// UUID (422), the media type (415), the bounded body (413, 408, 400), strict JSON (400), then
// exactly {} (422); origin is pipeline step 7, the second factor and the action record are
// server.ts's (withSecondFactorGate, withAdminTrail). In one transaction the caller is read first:
// no session 401, not a confirmed administrator in office 403. Only then does a ZD403 of an
// appointment RPC mean "no such person here" (themself, another institution's, a missing one): the
// same 404. Revocation answers false for any person without an open appointment, so for false it
// asks, in the same transaction, whether the person is an account of the caller's institution
// (app.mentorship_transfer_preview), and answers 404 when not. Who may is the SECURITY DEFINER
// RPC's in every case. A log line carries the route and the error, never an id.
import type { IncomingMessage, ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import { institutionAppointmentRoutes } from "../../contracts/index.ts";
import {
  createAccessListReader,
  readTransferPreview,
  type AccessListReader,
  type ActorTransaction,
  type WithActor,
} from "../../database/index.ts";
import type { ActionRecorder } from "../../log/index.ts";
import { liveSessionTokenFromCookie, recordActivity } from "../../session/index.ts";

import { accessListEntryOf } from "../access-list/index.ts";
import {
  decodeOnce,
  INSTITUTION_BODY_TIMEOUT_MS,
  readInstitutionJson,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type Route,
} from "../index.ts";

const [LIST, ADMIN_APPOINTMENT, ENGINEER_APPOINTMENT, ENGINEER_REVOCATION] =
  institutionAppointmentRoutes;

const IN_OFFICE = new Set(["admin", "network_engineer"]);

const CALLER_SQL = `SELECT a.user_id AS "userId", institution.actor_has_role('admin') AS admin FROM app.current_actor() a`;
const ADMIN_APPOINT_SQL = "SELECT institution.admin_appoint_admin($1) AS outcome";
const ENGINEER_APPOINT_SQL = "SELECT identity.appoint_network_engineer($1) AS outcome";
const ENGINEER_REVOKE_SQL = "SELECT identity.revoke_network_engineer($1) AS outcome";

type Answer =
  | { readonly ok: true; readonly body: Readonly<Record<string, boolean>> }
  | { readonly ok: false; readonly status: number; readonly code: string };

const REFUSED = {
  unauthorized: { ok: false, status: 401, code: "unauthorized" },
  forbidden: { ok: false, status: 403, code: "forbidden" },
  notFound: { ok: false, status: 404, code: "not_found" },
} as const satisfies Record<string, Answer>;

function codeOf(error: unknown): unknown {
  return error && typeof error === "object" && "code" in error ? error.code : undefined;
}

const isEmptyObject = (value: unknown): boolean =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.keys(value).length === 0;

async function callerOf(tx: ActorTransaction): Promise<"unauthorized" | "forbidden" | "admin"> {
  const { rows } = await tx.query<{ userId: unknown; admin: unknown }>(CALLER_SQL);
  if (rows.length > 1) throw new Error("invalid actor result");
  const row = rows[0];
  if (row?.userId === null || row?.userId === undefined) return "unauthorized";
  if (typeof row.admin !== "boolean") throw new Error("invalid actor result");
  return row.admin ? "admin" : "forbidden";
}

async function outcomeOf(tx: ActorTransaction, sql: string, userId: string): Promise<boolean> {
  const { rows } = await tx.query<{ outcome: unknown }>(sql, [userId]);
  const outcome = rows[0]?.outcome;
  if (rows.length !== 1 || typeof outcome !== "boolean") {
    throw new Error("invalid appointment result");
  }
  return outcome;
}

type Run = (token: string, userId: string) => Promise<Answer>;

/** An appointment: a ZD403 after the caller was read as an administrator is the same 404. */
function appoint(withActor: WithActor, sql: string): Run {
  return async (token, userId) => {
    let administrator = false;
    try {
      return await withActor(token, async (tx): Promise<Answer> => {
        const caller = await callerOf(tx);
        if (caller !== "admin") return REFUSED[caller];
        administrator = true;
        return { ok: true, body: { appointed: await outcomeOf(tx, sql, userId) } };
      });
    } catch (error) {
      const code = codeOf(error);
      if (code === "ZD401") return REFUSED.unauthorized;
      if (code === "ZD403") return administrator ? REFUSED.notFound : REFUSED.forbidden;
      throw error;
    }
  };
}

/** A revocation: false for a person who is not of the caller's institution is 404. */
function revoke(withActor: WithActor): Run {
  return async (token, userId) => {
    try {
      return await withActor(token, async (tx): Promise<Answer> => {
        const caller = await callerOf(tx);
        if (caller !== "admin") return REFUSED[caller];
        const revoked = await outcomeOf(tx, ENGINEER_REVOKE_SQL, userId);
        if (!revoked && (await readTransferPreview(tx, userId)) === null) {
          return REFUSED.notFound;
        }
        return { ok: true, body: { revoked } };
      });
    } catch (error) {
      const code = codeOf(error);
      if (code === "ZD401") return REFUSED.unauthorized;
      if (code === "ZD403") return REFUSED.forbidden;
      throw error;
    }
  };
}

export type InstitutionAppointmentRouteOptions = {
  readonly withActor: WithActor;
  readonly reader: AccessListReader;
  /** Session activity for an accepted mutation (session/recordActivity). */
  readonly recordActivity: (token: string) => Promise<unknown>;
  /** KONZ-ZAPIS-SRV: the action record; without it no read is recorded. */
  readonly record?: ActionRecorder;
  /** For tests: a shorter body deadline. */
  readonly timeoutMs?: number;
};

function edgeToken(request: IncomingMessage, response: ServerResponse): string | undefined {
  const site = request.headersDistinct["sec-fetch-site"];
  if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
    sendProblem(response, 403, "forbidden");
    return undefined;
  }
  const token = liveSessionTokenFromCookie(request.headers.cookie);
  if (token === undefined) sendProblem(response, 401, "unauthorized");
  return token;
}

function listRoute(options: InstitutionAppointmentRouteOptions): Route {
  const body = LIST.responses[0].body;
  return {
    contract: LIST,
    async handle(request, response) {
      const token = edgeToken(request, response);
      if (token === undefined) return;
      if ((request.url ?? "").includes("?")) return sendProblem(response, 422, "invalid_input");
      try {
        const result = await options.reader.read(token);
        if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (result.status === "forbidden") return sendProblem(response, 403, "forbidden");
        if (result.status !== "ok") return sendProblem(response, 503, "unavailable");
        const answer = {
          entries: result.entries.filter((row) => IN_OFFICE.has(row.role)).map(accessListEntryOf),
        };
        if (!Value.Check(body, answer))
          throw new Error("appointments: answer outside the contract");
        sendJson(response, 200, answer);
        options.record?.({
          actorKind: "account",
          actorId: result.viewer.userId,
          actorRole: "institution_admin",
          action: "log_read",
          subjectKind: "institution",
          subjectId: result.viewer.institutionId,
          requestId: requestIdOf(response),
        });
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), LIST.id);
        if (!response.headersSent) sendProblem(response, 503, "unavailable");
      }
    },
  };
}

type MutationContract =
  typeof ADMIN_APPOINTMENT | typeof ENGINEER_APPOINTMENT | typeof ENGINEER_REVOCATION;

function mutationRoute(
  contract: MutationContract,
  run: Run,
  options: InstitutionAppointmentRouteOptions,
): Route {
  const timeoutMs = options.timeoutMs ?? INSTITUTION_BODY_TIMEOUT_MS;
  const success = contract.responses[0].body;
  return {
    contract,
    async handle(request, response, params) {
      const userId = decodeOnce(params?.userId);
      const input = await readInstitutionJson(
        request,
        response,
        [userId],
        contract.request.maxBodyBytes,
        timeoutMs,
      );
      if (input === null) return;
      if (!isEmptyObject(input.value)) return sendProblem(response, 422, "invalid_input");
      try {
        const answer = await run(input.token, userId.toLowerCase());
        if (!answer.ok) return sendProblem(response, answer.status, answer.code);
        if (!Value.Check(success, answer.body)) {
          throw new Error("appointment answer outside its contract");
        }
        sendJson(response, 200, answer.body);
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
        return sendProblem(response, 503, "unavailable");
      }
      // Only an accepted answer counts, once written; a failure costs only the touch.
      void options.recordActivity(input.token).catch(() => undefined);
    },
  };
}

export function createInstitutionAppointmentRoutes(
  options: InstitutionAppointmentRouteOptions,
): Route[] {
  const { withActor } = options;
  return [
    listRoute(options),
    mutationRoute(ADMIN_APPOINTMENT, appoint(withActor, ADMIN_APPOINT_SQL), options),
    mutationRoute(ENGINEER_APPOINTMENT, appoint(withActor, ENGINEER_APPOINT_SQL), options),
    mutationRoute(ENGINEER_REVOCATION, revoke(withActor), options),
  ];
}

/** The routes over main's application withActor; server/server.ts mounts them. */
export function createInstitutionAppointmentRoutesFor(
  main: { readonly withActor: WithActor },
  { record }: { readonly record?: ActionRecorder } = {},
): Route[] {
  return createInstitutionAppointmentRoutes({
    withActor: main.withActor,
    reader: createAccessListReader(main.withActor),
    recordActivity: (token) => recordActivity(token, main.withActor),
    ...(record === undefined ? {} : { record }),
  });
}
