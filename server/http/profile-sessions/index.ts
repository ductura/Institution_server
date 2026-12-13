// POST-SRV-MOJE-SESIJE (owner 12. 12. 2026., Ductus#2071): the own sessions.
//   GET  /api/v1/profile/sessions                    profile.sessions.get
//   POST /api/v1/profile/sessions/{sessionId}/close  profile.session-close.post
//   POST /api/v1/profile/sessions/close-others       profile.sessions-close-others.post
// The caller comes only from the session cookie and the database keeps every
// call to the caller's own account (server/database/profile-sessions). The
// read notes the rough device of the calling session from its User-Agent
// (device.ts). A close is the logout's close (the session row, at once), and
// each closed session is one session_revoked record in the action record,
// with the closed session as its subject, which the person sees in the own
// view of the log; the answer never waits for the record. The origin layer
// checks the POSTs before they get here; a body is refused unread. An answer
// outside the contract, or a throw, is 503 and reported.
import type { IncomingMessage, ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import {
  OwnSessions,
  OwnSessionsClosed,
  profileSessionClosePost,
  profileSessionsCloseOthersPost,
  profileSessionsGet,
} from "../../contracts/index.ts";
import {
  createDeviceLabelReader,
  createOwnSessionsPort,
  type DeviceLabelReader,
  type OwnSessionActor,
  type OwnSessionsPort,
  type WithActor,
} from "../../database/index.ts";
import type { ActionRecorder } from "../../log/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import {
  readBodyWithLimit,
  refuse,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type Route,
  withDeviceLabel,
} from "../index.ts";
import { deviceOf } from "./device.ts";

// SRV-SESIJE-UREDAJ-PRIJAVA: the login notes the same rough device (server/http/auth-flow.ts).
export { deviceOf };

const BODY_TIMEOUT_MS = 5_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export type ProfileSessionsOptions = {
  /** KONZ-ZAPIS-SRV: the action record; without it nothing is recorded. */
  readonly record?: ActionRecorder;
  /**
   * KONZ-UREDJAJ-TRAJNI-SRV: the device label stored on the session; without
   * it the record carries the label of the session token (v1).
   */
  readonly deviceLabel?: DeviceLabelReader;
};

const crossSite = (request: IncomingMessage) => {
  const site = request.headersDistinct["sec-fetch-site"];
  return site !== undefined && (site.length !== 1 || site[0] !== "same-origin");
};

const hasQuery = (request: IncomingMessage) => {
  const target = request.url ?? "";
  const at = target.indexOf("?");
  return at >= 0 && target.length > at + 1;
};

/** A state-changing route has no body: anything sent is refused unread. */
async function noBody(request: IncomingMessage, response: ServerResponse): Promise<boolean> {
  const raw = await readBodyWithLimit(request, 0, BODY_TIMEOUT_MS);
  if (raw.ok) return true;
  refuse(response, raw.status, raw.reason);
  return false;
}

function outside(response: ServerResponse, id: string): void {
  reportServerError("route", new Error("answer outside the contract"), requestIdOf(response), id);
  sendProblem(response, 503, "unavailable");
}

/** The three routes over one port; tests pass a fake port and a fake recorder. */
export function createProfileSessionsRoutes(
  port: OwnSessionsPort,
  options: ProfileSessionsOptions = {},
): Route[] {
  // One session_revoked record per closed session, never awaited. An account
  // without a role of the record's list (none of student, teacher, mentor,
  // administrator, network engineer) has no record: the list has no role for it.
  const recordClosed = (
    response: ServerResponse,
    token: string,
    actor: OwnSessionActor,
    closed: readonly string[],
  ) => {
    const recordAction = options.record;
    const role = actor.role;
    if (recordAction === undefined || role === null) return;
    const requestId = requestIdOf(response);
    // KONZ-UREDJAJ-TRAJNI-SRV: from where, the device of the calling session as the server labelled it.
    withDeviceLabel(
      options.deviceLabel,
      token,
      (label) => {
        for (const sessionId of closed) {
          recordAction({
            actorKind: "account",
            actorId: actor.userId,
            actorRole: role,
            action: "session_revoked",
            subjectKind: "session",
            subjectId: sessionId,
            requestId,
            sessionId: actor.sessionId,
            deviceLabel: label,
          });
        }
      },
      recordAction,
    );
  };

  const list: Route = {
    contract: profileSessionsGet,
    async handle(request, response) {
      if (crossSite(request)) return sendProblem(response, 403, "forbidden");
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      if (hasQuery(request)) return sendProblem(response, 422, "invalid_input");
      try {
        const result = await port.read(token, deviceOf(request.headers["user-agent"]));
        if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (result.status === "ok") {
          const body = {
            sessions: result.sessions.map((session) => ({
              sessionId: session.sessionId,
              issuedAt: session.issuedAt.toISOString(),
              lastSeenAt: session.lastSeenAt.toISOString(),
              browser: session.device?.browser ?? "unknown",
              platform: session.device?.platform ?? "unknown",
              current: session.current,
            })),
          };
          if (Value.Check(OwnSessions, body)) return sendJson(response, 200, body);
          return outside(response, profileSessionsGet.id);
        }
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), profileSessionsGet.id);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };

  const close: Route = {
    contract: profileSessionClosePost,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      if (!(await noBody(request, response))) return;
      const sessionId = params?.sessionId;
      // A malformed id names no session: the same as another's.
      if (typeof sessionId !== "string" || !UUID.test(sessionId)) {
        return sendProblem(response, 404, "not_found");
      }
      try {
        const result = await port.close(token, sessionId);
        if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (result.status === "not_found") return sendProblem(response, 404, "not_found");
        if (result.status === "current") return sendProblem(response, 409, "conflict");
        if (result.status === "closed") {
          response.writeHead(204, { "cache-control": "no-store" });
          response.end();
          recordClosed(response, token, result.actor, [sessionId]);
          return;
        }
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), profileSessionClosePost.id);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };

  const closeOthers: Route = {
    contract: profileSessionsCloseOthersPost,
    async handle(request, response) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      if (!(await noBody(request, response))) return;
      try {
        const result = await port.closeOthers(token);
        if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (result.status === "closed") {
          const body = { closed: result.closed.length };
          if (!Value.Check(OwnSessionsClosed, body)) {
            return outside(response, profileSessionsCloseOthersPost.id);
          }
          sendJson(response, 200, body);
          recordClosed(response, token, result.actor, result.closed);
          return;
        }
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), profileSessionsCloseOthersPost.id);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };

  return [list, close, closeOthers];
}

/** The routes over main's application withActor; server/server.ts mounts them. */
export function createProfileSessionsRoutesFor(
  main: { withActor: WithActor },
  options: ProfileSessionsOptions = {},
): Route[] {
  return createProfileSessionsRoutes(createOwnSessionsPort(main.withActor), {
    deviceLabel: createDeviceLabelReader(main.withActor),
    ...options,
  });
}
