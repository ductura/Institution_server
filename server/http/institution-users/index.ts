// ADM-KOR-1-SRV: GET /api/v1/institution/users, one page of the users of the
// administrator's own institution. Order of the checks: a browser request from
// another site is 403 before the session is read; no live session is 401; a
// query outside the contract is 422; then app.institution_users decides whether
// the caller is a confirmed administrator (403). The second factor is asked for
// by the gate around every administrator route (second-factor-gate.ts), before
// this handler. lastSignInAt is always null until the owner decides (DAN-581).
// A page that was sent is recorded once as log_read on the institution, without
// the people on it or the filter; a refusal is not recorded.
import type { IncomingMessage, ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import { institutionUsersGet } from "../../contracts/index.ts";
import {
  createInstitutionUsersReader,
  type InstitutionUserRow,
  type InstitutionUsersQuery,
  type InstitutionUsersReader,
  type WithActor,
} from "../../database/index.ts";
import type { ActionRecorder } from "../../log/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import { reportServerError, requestIdOf, sendJson, sendProblem, type Route } from "../index.ts";

export type InstitutionUsersOptions = {
  /** KONZ-ZAPIS-SRV: the action record; without it no read is recorded. */
  readonly record?: ActionRecorder;
};

const QUERY = institutionUsersGet.request.query!;
const BODY = institutionUsersGet.responses[0]!.body!;

/** The user of the contract for a row of the reader. */
export function institutionUserOf(row: InstitutionUserRow) {
  return {
    personId: row.personId,
    name: row.name,
    roles: [...row.roles],
    state: row.state,
    lastSignInAt: null,
  };
}

/** The query of the contract, each name at most once, or undefined for any other. */
export function institutionUsersQueryOf(search: string): InstitutionUsersQuery | undefined {
  const seen: Record<string, string> = {};
  for (const [name, value] of new URLSearchParams(search)) {
    if (Object.hasOwn(seen, name)) return undefined;
    seen[name] = value;
  }
  if (!Value.Check(QUERY, seen)) return undefined;
  const { page, role, state } = seen as { page?: string } & Partial<
    Pick<InstitutionUsersQuery, "role" | "state">
  >;
  return { page: page === undefined ? 1 : Number(page), role: role ?? null, state: state ?? null };
}

/** The session token of a read the edge may let through; sends the 403 or 401 itself otherwise. */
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

function searchOf(request: IncomingMessage): string {
  const target = request.url ?? "";
  const at = target.indexOf("?");
  return at >= 0 ? target.slice(at + 1) : "";
}

export function createInstitutionUsersRoute(
  reader: InstitutionUsersReader,
  options: InstitutionUsersOptions = {},
): Route {
  const contract = institutionUsersGet;
  return {
    contract,
    async handle(request, response) {
      const token = edgeToken(request, response);
      if (token === undefined) return;
      const query = institutionUsersQueryOf(searchOf(request));
      if (query === undefined) return sendProblem(response, 422, "invalid_input");
      try {
        const result = await reader.read(token, query);
        if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (result.status === "forbidden") return sendProblem(response, 403, "forbidden");
        if (result.status === "invalid") return sendProblem(response, 422, "invalid_input");
        if (result.status !== "ok") return sendProblem(response, 503, "unavailable");
        const answer = {
          users: result.users.map(institutionUserOf),
          page: query.page,
          total: result.total,
        };
        if (!Value.Check(BODY, answer)) {
          throw new Error("institution users: answer outside the contract");
        }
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
        reportServerError("route", error, requestIdOf(response), contract.id);
        if (!response.headersSent) sendProblem(response, 503, "unavailable");
      }
    },
  };
}

/** The page of users over main's application withActor; server/server.ts mounts it. */
export function createInstitutionUsersRoutesFor(
  main: { withActor: WithActor },
  options: InstitutionUsersOptions = {},
): Route[] {
  return [createInstitutionUsersRoute(createInstitutionUsersReader(main.withActor), options)];
}
