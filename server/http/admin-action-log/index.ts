// GET /api/v1/institution/admin-actions (SRV-ADMIN-1, NF-7 OA-3; contract
// institution.admin-actions.get): the log of administrator and operator
// actions of the caller's institution, read only. Who may read it (a
// confirmed administrator) is the database's. A cross-site request and any
// query are refused; an answer outside the contract, or a throw, is 503 and
// the throw is reported.
//
// GET /api/v1/institution/admin-actions/page (NF-A-DNEVNIK-IMENA-SRV;
// contract institution.admin-actions.page.get): the same log by pages of 50,
// filtered by kind of action and period, each entry with the name of the
// account that acted. A repeated, unknown or malformed parameter, or since not
// before until, is 422; a page after the last is 404.
//
// GET /api/v1/institution/admin-actions-v2/page (ARH-S9d; contract
// institution.admin-actions-second.page.get): the same page over every kind of
// action the log holds. The first two routes keep their closed list of kinds.
import { Value } from "@sinclair/typebox/value";

import {
  ADMIN_ACTION_KINDS,
  ADMIN_ACTION_KINDS_SECOND,
  ADMIN_ACTIONS_MAX_PAGE,
  ADMIN_ACTIONS_PAGE,
  ADMIN_ACTIONS_PAGE_SIZE,
  adminActionsGet,
  adminActionsPageGet,
  adminActionsSecondPageGet,
} from "../../contracts/index.ts";
import {
  createAdminActionLog,
  type AdminActionFilter,
  type AdminActionLog,
  type AdminActionSecondFilter,
  type WithActor,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import {
  isRealDate,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type Route,
} from "../index.ts";

const BODY = adminActionsGet.responses[0]!.body!;

const QUERY_NAMES: ReadonlySet<string> = new Set(["action", "since", "until", "page"]);
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const PAGE = /^[1-9]\d{0,4}$/;

/** A Date.toISOString instant that names a real moment exactly (no 2026-02-30). */
function instantOf(value: string): number | undefined {
  if (!INSTANT.test(value) || !isRealDate(value)) return undefined;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value ? time : undefined;
}

/**
 * The filter of the query after `?`, or undefined (422) for a repeated or
 * unknown name, a malformed value, or since not before until.
 */
export function pageFilterOf(search: string): AdminActionFilter | undefined {
  return filterOf(search, ADMIN_ACTION_KINDS);
}

/** pageFilterOf over every kind the log holds. */
export function secondPageFilterOf(search: string): AdminActionSecondFilter | undefined {
  return filterOf(search, ADMIN_ACTION_KINDS_SECOND);
}

function filterOf<K extends string>(
  search: string,
  kinds: readonly K[],
): AdminActionFilter<K> | undefined {
  const params = new URLSearchParams(search);
  const seen = new Map<string, string>();
  for (const [name, value] of params) {
    if (!QUERY_NAMES.has(name) || seen.has(name)) return undefined;
    seen.set(name, value);
  }
  const action = seen.get("action");
  if (action !== undefined && !(kinds as readonly string[]).includes(action)) {
    return undefined;
  }
  const from = seen.get("since");
  const to = seen.get("until");
  const fromAt = from === undefined ? null : instantOf(from);
  const toAt = to === undefined ? null : instantOf(to);
  if (fromAt === undefined || toAt === undefined) return undefined;
  if (fromAt !== null && toAt !== null && fromAt >= toAt) return undefined;
  const pageText = seen.get("page") ?? "1";
  if (!PAGE.test(pageText)) return undefined;
  const page = Number(pageText);
  if (page > ADMIN_ACTIONS_MAX_PAGE) return undefined;
  return {
    action: (action ?? null) as K | null,
    from: from ?? null,
    to: to ?? null,
    offset: (page - 1) * ADMIN_ACTIONS_PAGE_SIZE,
    limit: ADMIN_ACTIONS_PAGE_SIZE,
  };
}

export function createAdminActionLogRoute(log: AdminActionLog): Route {
  return {
    contract: adminActionsGet,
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
        const result = await log.read(token, ADMIN_ACTIONS_PAGE);
        if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (result.status === "forbidden") return sendProblem(response, 403, "forbidden");
        if (result.status === "ok") {
          const answer = { entries: result.entries, truncated: result.truncated };
          if (Value.Check(BODY, answer)) return sendJson(response, 200, answer);
          reportServerError(
            "route",
            new Error("answer outside the contract"),
            requestIdOf(response),
            adminActionsGet.id,
          );
        }
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), adminActionsGet.id);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };
}

/** The route over main's application withActor; server/server.ts mounts it. */
export function createAdminActionLogRouteFor(main: { withActor: WithActor }): Route {
  return createAdminActionLogRoute(createAdminActionLog(main.withActor));
}

function pageRoute<F extends { readonly offset: number }>(
  contract: typeof adminActionsPageGet | typeof adminActionsSecondPageGet,
  parse: (search: string) => F | undefined,
  read: (
    token: string,
    filter: F,
  ) => ReturnType<AdminActionLog["readPage"]> | ReturnType<AdminActionLog["readSecondPage"]>,
): Route {
  const pageBody = contract.responses[0]!.body!;
  return {
    contract,
    async handle(request, response) {
      const site = request.headersDistinct["sec-fetch-site"];
      if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
        return sendProblem(response, 403, "forbidden");
      }
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const target = request.url ?? "";
      const queryAt = target.indexOf("?");
      const filter = parse(queryAt >= 0 ? target.slice(queryAt + 1) : "");
      if (filter === undefined) return sendProblem(response, 422, "invalid_input");
      try {
        const result = await read(token, filter);
        if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (result.status === "forbidden") return sendProblem(response, 403, "forbidden");
        if (result.status === "ok") {
          // No row on a page after the first: there is no such page.
          if (result.total === null) {
            if (filter.offset > 0) return sendProblem(response, 404, "not_found");
          }
          const answer = {
            entries: result.entries,
            page: filter.offset / ADMIN_ACTIONS_PAGE_SIZE + 1,
            pageSize: ADMIN_ACTIONS_PAGE_SIZE,
            total: result.total ?? 0,
          };
          if (Value.Check(pageBody, answer)) return sendJson(response, 200, answer);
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

export function createAdminActionLogPageRoute(log: AdminActionLog): Route {
  return pageRoute(adminActionsPageGet, pageFilterOf, (token, filter) =>
    log.readPage(token, filter),
  );
}

export function createAdminActionLogSecondPageRoute(log: AdminActionLog): Route {
  return pageRoute(adminActionsSecondPageGet, secondPageFilterOf, (token, filter) =>
    log.readSecondPage(token, filter),
  );
}

/** The page route over main's application withActor; server/server.ts mounts it. */
export function createAdminActionLogPageRouteFor(main: { withActor: WithActor }): Route {
  return createAdminActionLogPageRoute(createAdminActionLog(main.withActor));
}

/** The second page route over main's application withActor; server/server.ts mounts it. */
export function createAdminActionLogSecondPageRouteFor(main: { withActor: WithActor }): Route {
  return createAdminActionLogSecondPageRoute(createAdminActionLog(main.withActor));
}
