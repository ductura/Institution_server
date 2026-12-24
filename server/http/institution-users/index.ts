// ADM-KOR-1-SRV: GET /api/v1/institution/users, one page of the users of the
// administrator's own institution. Order of the checks: a browser request from
// another site is 403 before the session is read; no live session is 401; a
// query outside the contract is 422; then app.institution_users decides whether
// the caller is a confirmed administrator (403). The second factor is asked for
// by the gate around every administrator route (second-factor-gate.ts), before
// this handler. lastSignInAt is always null until the owner decides (DAN-581).
// A page that was sent is recorded once as log_read on the institution, without
// the people on it or the filter; a refusal is not recorded.
//
// D1 (Ductus#2077): GET /api/v1/institution/users/search finds people by a part
// of the name under the same checks, in the same order. Its record says neither
// whom it found nor what was searched for.
import type { IncomingMessage, ServerResponse } from "node:http";

import type { TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";

import { institutionUsersGet, institutionUsersSearchGet } from "../../contracts/index.ts";
import {
  createInstitutionUsersReader,
  type InstitutionUserFoundRow,
  type InstitutionUserRow,
  type InstitutionUsersQuery,
  type InstitutionUsersReader,
  type InstitutionUsersSearchQuery,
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
const SEARCH_QUERY = institutionUsersSearchGet.request.query!;
const SEARCH_BODY = institutionUsersSearchGet.responses[0]!.body!;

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

/** The person of the contract for a row the search found. */
export function institutionUserFoundOf(row: InstitutionUserFoundRow) {
  return {
    personId: row.personId,
    name: row.name,
    roles: [...row.roles],
    state: row.state,
    sameName: row.sameName,
    sameNameAndRoles: row.sameNameAndRoles,
  };
}

/** The parameters of a query, or undefined when one is there twice. */
function parametersOf(search: string): Record<string, string> | undefined {
  const seen: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const [name, value] of new URLSearchParams(search)) {
    if (Object.hasOwn(seen, name)) return undefined;
    seen[name] = value;
  }
  return { ...seen };
}

/** The query of the contract, each name at most once, or undefined for any other. */
export function institutionUsersQueryOf(search: string): InstitutionUsersQuery | undefined {
  const seen = parametersOf(search);
  if (seen === undefined || !Value.Check(QUERY, seen)) return undefined;
  const { page, role, state } = seen as { page?: string } & Partial<
    Pick<InstitutionUsersQuery, "role" | "state">
  >;
  return { page: page === undefined ? 1 : Number(page), role: role ?? null, state: state ?? null };
}

/** A name worth searching for: no control character, and at least 2 characters besides spaces and marks. */
const searchable = (name: string) =>
  !/\p{Cc}/u.test(name) && [...name.normalize("NFKD").replace(/[\s\p{M}]/gu, "")].length >= 2;

/** The same for the search by name. */
export function institutionUsersSearchQueryOf(
  search: string,
): InstitutionUsersSearchQuery | undefined {
  const seen = parametersOf(search);
  if (seen === undefined || !Value.Check(SEARCH_QUERY, seen)) return undefined;
  const { name, role, state, appointable } = seen as {
    name: string;
    appointable?: "true";
  } & Partial<Pick<InstitutionUsersSearchQuery, "role" | "state">>;
  if (!searchable(name)) return undefined;
  return { name, role: role ?? null, state: state ?? null, appointable: appointable === "true" };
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

type Read<Ok> =
  | (Ok & { status: "ok"; viewer: { readonly userId: string; readonly institutionId: string } })
  | { status: "unauthenticated" | "forbidden" | "invalid" | "unavailable" };

/** One read of the users: the checks before it, its answer and its record. */
function readRoute<Query, Ok>(
  contract: Route["contract"],
  body: TSchema,
  queryOf: (search: string) => Query | undefined,
  read: (token: string, query: Query) => Promise<Read<Ok>>,
  answerOf: (result: Ok, query: Query) => unknown,
  options: InstitutionUsersOptions,
): Route {
  return {
    contract,
    async handle(request, response) {
      const token = edgeToken(request, response);
      if (token === undefined) return;
      const query = queryOf(searchOf(request));
      if (query === undefined) return sendProblem(response, 422, "invalid_input");
      try {
        const result = await read(token, query);
        if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (result.status === "forbidden") return sendProblem(response, 403, "forbidden");
        if (result.status === "invalid") return sendProblem(response, 422, "invalid_input");
        if (result.status !== "ok") return sendProblem(response, 503, "unavailable");
        const answer = answerOf(result, query);
        if (!Value.Check(body, answer)) {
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

export function createInstitutionUsersRoute(
  reader: Pick<InstitutionUsersReader, "read">,
  options: InstitutionUsersOptions = {},
): Route {
  return readRoute(
    institutionUsersGet,
    BODY,
    institutionUsersQueryOf,
    (token, query) => reader.read(token, query),
    (result, query) => ({
      users: result.users.map(institutionUserOf),
      page: query.page,
      total: result.total,
    }),
    options,
  );
}

export function createInstitutionUsersSearchRoute(
  reader: Pick<InstitutionUsersReader, "search">,
  options: InstitutionUsersOptions = {},
): Route {
  return readRoute(
    institutionUsersSearchGet,
    SEARCH_BODY,
    institutionUsersSearchQueryOf,
    (token, query) => reader.search(token, query),
    (result) => ({ users: result.users.map(institutionUserFoundOf), more: result.more }),
    options,
  );
}

/** The page of users and the search over main's application withActor; server/server.ts mounts them. */
export function createInstitutionUsersRoutesFor(
  main: { withActor: WithActor },
  options: InstitutionUsersOptions = {},
): Route[] {
  const reader = createInstitutionUsersReader(main.withActor);
  return [
    createInstitutionUsersRoute(reader, options),
    createInstitutionUsersSearchRoute(reader, options),
  ];
}
