// GET and POST /api/v1/institution/legal-holds/{holdId}/withheld-items (R-152;
// contracts institution.withheld-items.get and institution.withheld-items.post).
// The HTTP edge only: who may record and read is the database's. A path id that
// is no UUID is 404, as the hold cannot exist; a body the contract does not
// accept, so any field with text, is 422; an answer outside the contract, or a
// throw, is 503 and is reported.
import { Value } from "@sinclair/typebox/value";

import { ROUTES } from "../../contracts/index.ts";
import { createWithheldItems, type WithActor, type WithheldItems } from "../../database/index.ts";
import { liveSessionTokenFromCookie, recordActivity } from "../../session/index.ts";

import {
  INSTITUTION_BODY_TIMEOUT_MS,
  readInstitutionJson,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type Route,
} from "../index.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function contractOf(id: string) {
  const contract = ROUTES.find((route) => route.id === id);
  const body = contract?.responses[0]?.body;
  if (contract === undefined || body === undefined) throw new Error(`no contract ${id}`);
  return { contract, body };
}

const REFUSALS: ReadonlyMap<string, readonly [number, string]> = new Map([
  ["unauthenticated", [401, "unauthorized"]],
  ["forbidden", [403, "forbidden"]],
  ["not_found", [404, "not_found"]],
  ["conflict", [409, "conflict"]],
  ["invalid", [422, "invalid_input"]],
] as const);

const refusalOf = (status: string): readonly [number, string] =>
  REFUSALS.get(status) ?? [503, "unavailable"];

export type WithheldItemRouteOptions = {
  readonly items: WithheldItems;
  /** Session activity for an accepted mutation (session/recordActivity). */
  readonly recordActivity: (token: string) => Promise<unknown>;
  /** For tests: a shorter body deadline. */
  readonly timeoutMs?: number;
};

function listRoute({ items }: WithheldItemRouteOptions): Route {
  const { contract, body } = contractOf("institution.withheld-items.get");
  return {
    contract,
    async handle(request, response, params) {
      const site = request.headersDistinct["sec-fetch-site"];
      if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
        return sendProblem(response, 403, "forbidden");
      }
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const holdId = params?.holdId ?? "";
      if (!UUID.test(holdId)) return sendProblem(response, 404, "not_found");
      try {
        const result = await items.list(token, holdId.toLowerCase());
        if (result.status !== "ok") {
          const [status, code] = refusalOf(result.status);
          return sendProblem(response, status, code);
        }
        const answer = { items: result.items };
        if (Value.Check(body, answer)) return sendJson(response, 200, answer);
        reportServerError(
          "route",
          new Error("answer outside the contract"),
          requestIdOf(response),
          contract.id,
        );
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };
}

function recordRoute(options: WithheldItemRouteOptions): Route {
  const { contract, body } = contractOf("institution.withheld-items.post");
  const input = contract.request.body!;
  const timeoutMs = options.timeoutMs ?? INSTITUTION_BODY_TIMEOUT_MS;
  return {
    contract,
    async handle(request, response, params) {
      const read = await readInstitutionJson(
        request,
        response,
        [],
        contract.request.maxBodyBytes!,
        timeoutMs,
      );
      if (read === null) return;
      const holdId = params?.holdId ?? "";
      if (!UUID.test(holdId)) return sendProblem(response, 404, "not_found");
      if (!Value.Check(input, read.value)) return sendProblem(response, 422, "invalid_input");
      const sent = read.value as {
        itemType: string;
        basis: string;
        itemDate: string;
        requestKey?: string;
      };
      try {
        const result = await options.items.record(read.token, holdId.toLowerCase(), {
          itemType: sent.itemType,
          basis: sent.basis,
          itemDate: sent.itemDate,
          requestKey: sent.requestKey?.toLowerCase(),
        });
        if (result.status !== "ok") {
          const [status, code] = refusalOf(result.status);
          return sendProblem(response, status, code);
        }
        const answer = { itemId: result.itemId };
        if (Value.Check(body, answer)) {
          sendJson(response, 201, answer);
          void options.recordActivity(read.token).catch(() => undefined);
          return;
        }
        reportServerError(
          "route",
          new Error("answer outside the contract"),
          requestIdOf(response),
          contract.id,
        );
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };
}

/** The two routes over one port: the list and the record. */
export function createWithheldItemRoutes(options: WithheldItemRouteOptions): Route[] {
  return [listRoute(options), recordRoute(options)];
}

/** The routes over main's application withActor; server/server.ts mounts them. */
export function createWithheldItemRoutesFor(main: { withActor: WithActor }): Route[] {
  return createWithheldItemRoutes({
    items: createWithheldItems(main.withActor),
    recordActivity: (token) => recordActivity(token, main.withActor),
  });
}
