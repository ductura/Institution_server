// SRV-OP-SESIJE-UZIVO (owner 3. 12. 2026., Ductus#2063): the live view of
// sessions, two doors over one reader.
//   GET /api/v1/ops/sessions/live          ops.sessions-live.get, every
//       institution. An operator path: step 3 (network) and step 8 (operator
//       list, second factor) let only an operator reach this handler, and the
//       database refuses any account that is not an operator (403).
//   GET /api/v1/institution/sessions/live  institution.sessions-live.get, the
//       caller's institution; who may read it (a confirmed administrator) is
//       the database's.
// The handler adds the same-origin read and the cursor check; an answer
// outside the contract, or a throw, is 503 and the throw is reported. Every
// answer of 200 hands one operator.sessions_viewed record to the log, never
// awaited: a read never waits for the log, and a failed write loses only it.
import { Value } from "@sinclair/typebox/value";

import {
  institutionSessionsLiveGet,
  opsSessionsLiveGet,
  SESSION_ROLES,
  SESSIONS_LIVE_PAGE,
} from "../../contracts/index.ts";
import {
  createDeviceLabelReader,
  createLiveSessionsReader,
  type DeviceLabelReader,
  type LiveSessionScope,
  type LiveSessionsCursor,
  type LiveSessionsReader,
  type WithActor,
} from "../../database/index.ts";
import type { ActionRecorder, LogWriter } from "../../log/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import {
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type Route,
  withDeviceLabel,
} from "../index.ts";

const BODY = opsSessionsLiveGet.responses[0]!.body!;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;
const KEYS = new Set(["afterIssuedAt", "afterSessionId"]);

/**
 * The cursor of the query: none, or both halves exactly once, the time as
 * Date.toISOString writes it and the id as a lowercase UUID. Anything else,
 * any other or repeated parameter included, is undefined (422).
 */
export function cursorOf(target: string): LiveSessionsCursor | null | undefined {
  const queryAt = target.indexOf("?");
  if (queryAt < 0) return null;
  const params = new URLSearchParams(target.slice(queryAt + 1));
  const keys = [...params.keys()];
  if (keys.length === 0) return null;
  if (keys.length !== 2 || new Set(keys).size !== 2 || !keys.every((key) => KEYS.has(key))) {
    return undefined;
  }
  const at = params.get("afterIssuedAt")!;
  const sessionId = params.get("afterSessionId")!;
  if (!INSTANT.test(at) || !UUID.test(sessionId)) return undefined;
  const issuedAt = new Date(at);
  // 2026-02-30T00:00:00.000Z parses to 2 March: only a real instant passes.
  if (Number.isNaN(issuedAt.getTime()) || issuedAt.toISOString() !== at) return undefined;
  return { issuedAt, sessionId };
}

export type SessionsLiveOptions = {
  /** The log service; without it the route answers but records nothing. */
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
  /** For tests: the clock of the record. */
  readonly now?: () => Date;
};

function createRoute(
  scope: LiveSessionScope,
  reader: LiveSessionsReader,
  options: SessionsLiveOptions,
): Route {
  const contract = scope === "all" ? opsSessionsLiveGet : institutionSessionsLiveGet;
  const now = options.now ?? (() => new Date());
  // The operator path answers 401 as step 8 does, an institution route as the
  // other institution routes do (institution.admin-actions.get).
  const unauthenticated = scope === "all" ? "unauthenticated" : "unauthorized";
  return {
    contract,
    async handle(request, response) {
      const site = request.headersDistinct["sec-fetch-site"];
      if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
        return sendProblem(response, 403, "forbidden");
      }
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, unauthenticated);
      const after = cursorOf(request.url ?? "");
      if (after === undefined) return sendProblem(response, 422, "invalid_input");
      try {
        const result = await reader.read(token, scope, after);
        if (result.status === "unauthenticated") {
          return sendProblem(response, 401, unauthenticated);
        }
        if (result.status === "forbidden") return sendProblem(response, 403, "forbidden");
        if (result.status === "invalid_input") return sendProblem(response, 422, "invalid_input");
        if (result.status === "ok") {
          const byRole = SESSION_ROLES.map((role) => ({
            role,
            sessions: result.counts
              .filter((count) => count.role === role)
              .reduce((sum, count) => sum + count.sessions, 0),
          }));
          const perInstitution = new Map<string, number>();
          for (const count of result.counts) {
            perInstitution.set(
              count.institutionId,
              (perInstitution.get(count.institutionId) ?? 0) + count.sessions,
            );
          }
          const byInstitution = [...perInstitution]
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([institutionId, sessions]) => ({ institutionId, sessions }));
          const sessions = result.sessions.map((session) => ({
            sessionId: session.sessionId,
            issuedAt: session.issuedAt.toISOString(),
            lastSeenAt: session.lastSeenAt.toISOString(),
            userId: session.userId,
            role: session.role,
            institutionId: session.institutionId,
          }));
          const last = sessions.at(-1);
          const answer = {
            asOf: result.asOf.toISOString(),
            total: byRole.reduce((sum, entry) => sum + entry.sessions, 0),
            byRole,
            byInstitution,
            sessions,
            next:
              sessions.length === SESSIONS_LIVE_PAGE && last !== undefined
                ? { afterIssuedAt: last.issuedAt, afterSessionId: last.sessionId }
                : null,
          };
          if (Value.Check(BODY, answer)) {
            sendJson(response, 200, answer);
            // The read as one action record: the administrator reads its
            // institution, the operator every one (no subject).
            const recordAction = options.record;
            const requestId = requestIdOf(response);
            const shown = new Set(sessions.map((session) => session.userId));
            // KONZ-UREDJAJ-TRAJNI-SRV: from where, the device as the server labelled it.
            if (recordAction !== undefined) {
              withDeviceLabel(
                options.deviceLabel,
                token,
                (label) => {
                  const viewed = {
                    actorKind: "account",
                    actorId: result.viewer.userId,
                    actorRole: scope === "institution" ? "institution_admin" : "operator",
                    action: "sessions_viewed",
                    requestId,
                    deviceLabel: label,
                  } as const;
                  recordAction({
                    ...viewed,
                    ...(scope === "institution"
                      ? { subjectKind: "institution", subjectId: result.viewer.institutionId }
                      : { subjectKind: "none" }),
                  });
                  // KONZ-PREGLED-VIDLJIV-SRV: one more record for each other account
                  // whose session the page showed, so that account finds the read
                  // in its own view of the log. One per account, not per session.
                  for (const userId of shown) {
                    if (userId === result.viewer.userId) continue;
                    recordAction({ ...viewed, subjectKind: "account", subjectId: userId });
                  }
                },
                recordAction,
              );
            }
            if (options.log !== undefined) {
              const log = options.log;
              const record = {
                time: now().toISOString(),
                event: "operator.sessions_viewed",
                requestId: requestIdOf(response),
                accountKind: scope === "institution" ? "institution_admin" : "anonymous",
                fields: {
                  scope,
                  institutionId: result.viewer.institutionId,
                  userId: result.viewer.userId,
                  returned: sessions.length,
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
            contract.id,
          );
        }
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };
}

/** Both routes over one reader; tests pass a fake reader and a fake log. */
export function createSessionsLiveRoutes(
  reader: LiveSessionsReader,
  options: SessionsLiveOptions = {},
): Route[] {
  return [createRoute("all", reader, options), createRoute("institution", reader, options)];
}

/** Both routes over main's application withActor; server/server.ts mounts them. */
export function createSessionsLiveRoutesFor(
  main: { withActor: WithActor },
  options: SessionsLiveOptions = {},
): Route[] {
  return createSessionsLiveRoutes(createLiveSessionsReader(main.withActor), {
    deviceLabel: createDeviceLabelReader(main.withActor),
    ...options,
  });
}
