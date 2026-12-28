// NAS-ROK-1-SRV: the HTTP edge of the three reads of an administrator about the end of a role
// (institution.role-expiry.get, institution.role-expiries.get, institution.work-without-role.get),
// exactly as their contracts stand. The order: another site (403), the session (401), the path or the
// query outside the contract (422); then the SECURITY DEFINER read decides who may (403). The second
// factor is asked for by the gate around every administrator route, before this handler. A read that
// was sent is recorded once as log_read on the institution, without the people it was about.
import type { IncomingMessage, ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import {
  EXPIRY_ROLES,
  ROLE_EXPIRIES_DAYS,
  roleExpiriesGet,
  roleExpiryGet,
  workWithoutRoleGet,
} from "../../contracts/index.ts";
import { createRoleEndsStore, type RoleEndsStore, type WithActor } from "../../database/index.ts";
import type { ActionRecorder } from "../../log/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import {
  decodeOnce,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type Route,
} from "../index.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The refusal a database error stands for, or undefined. */
const REFUSALS = new Map<unknown, readonly [number, string]>([
  ["ZD401", [401, "unauthorized"]],
  ["ZD403", [403, "forbidden"]],
  ["ZD422", [422, "invalid_input"]],
]);

export type RoleEndsOptions = {
  readonly store: RoleEndsStore;
  /** KONZ-ZAPIS-SRV: the action record; without it no read is recorded. */
  readonly record?: ActionRecorder;
};

type Contract = typeof roleExpiryGet | typeof roleExpiriesGet | typeof workWithoutRoleGet;
type Read = {
  /** The answer, or null for the 404 of a role that is not there. */
  readonly body: object | null;
  readonly viewer: { readonly userId: string; readonly institutionId: string };
};

function codeOf(error: unknown): unknown {
  try {
    return error && typeof error === "object" && "code" in error ? error.code : undefined;
  } catch {
    return undefined;
  }
}

/** The query of the contract, each name at most once, or undefined for any other. */
export function roleEndsQueryOf(
  contract: typeof roleExpiriesGet | typeof workWithoutRoleGet,
  url: string,
): { page: number; days: number } | undefined {
  const at = url.indexOf("?");
  const entries = [...new URLSearchParams(at < 0 ? "" : url.slice(at + 1))];
  const seen = Object.fromEntries(entries) as { page?: string; days?: string };
  if (entries.length !== Object.keys(seen).length) return undefined;
  if (!Value.Check(contract.request.query, seen)) return undefined;
  return { page: Number(seen.page ?? 1), days: Number(seen.days ?? ROLE_EXPIRIES_DAYS) };
}

export function createRoleEndsRoutes({ store, record }: RoleEndsOptions): Route[] {
  /** One read: the checks before it, its answer and its record. asked returns undefined for a 422. */
  const route = (
    contract: Contract,
    asked: (
      request: IncomingMessage,
      params: Record<string, string> | undefined,
    ) => ((token: string) => Promise<Read>) | undefined,
  ): Route => ({
    contract,
    async handle(request: IncomingMessage, response: ServerResponse, params) {
      const site = request.headersDistinct["sec-fetch-site"];
      if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
        return sendProblem(response, 403, "forbidden");
      }
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const read = asked(request, params);
      if (read === undefined) return sendProblem(response, 422, "invalid_input");
      try {
        const { body, viewer } = await read(token);
        if (body === null) return sendProblem(response, 404, "not_found");
        if (!Value.Check(contract.responses[0].body, body)) {
          throw new Error("role ends: answer outside the contract");
        }
        sendJson(response, 200, body);
        record?.({
          actorKind: "account",
          actorId: viewer.userId,
          actorRole: "institution_admin",
          action: "log_read",
          subjectKind: "institution",
          subjectId: viewer.institutionId,
          requestId: requestIdOf(response),
        });
      } catch (error) {
        const refusal = response.headersSent ? undefined : REFUSALS.get(codeOf(error));
        if (refusal !== undefined) return sendProblem(response, refusal[0], refusal[1]);
        reportServerError("route", error, requestIdOf(response), contract.id);
        if (!response.headersSent) sendProblem(response, 503, "unavailable");
      }
    },
  });

  return [
    route(roleExpiryGet, (request, params) => {
      const userId = decodeOnce(params?.userId);
      const named = decodeOnce(params?.role);
      const role = EXPIRY_ROLES.find((candidate) => candidate === named);
      if (!UUID.test(userId) || role === undefined) return undefined;
      return async (token) => {
        const { result, viewer } = await store.expiry(token, userId.toLowerCase(), role);
        return { body: result, viewer };
      };
    }),
    route(roleExpiriesGet, (request) => {
      const query = roleEndsQueryOf(roleExpiriesGet, request.url ?? "");
      if (query === undefined) return undefined;
      return async (token) => {
        const { result, viewer } = await store.expiries(token, query.page, query.days);
        return { body: { roles: result.items, page: query.page, total: result.total }, viewer };
      };
    }),
    route(workWithoutRoleGet, (request) => {
      const query = roleEndsQueryOf(workWithoutRoleGet, request.url ?? "");
      if (query === undefined) return undefined;
      return async (token) => {
        const { result, viewer } = await store.workWithoutRole(token, query.page);
        return { body: { people: result.items, page: query.page, total: result.total }, viewer };
      };
    }),
  ];
}

/** The three reads over the main database; server/server.ts mounts them. */
export function createRoleEndsRoutesFor(
  main: { readonly withActor: WithActor },
  options: Pick<RoleEndsOptions, "record"> = {},
): Route[] {
  return createRoleEndsRoutes({ store: createRoleEndsStore(main.withActor), ...options });
}
