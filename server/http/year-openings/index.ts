// NF-A-NOVA-GODINA-SRV (Ductus#2064; orchestrator's decision c.7606102037): the administrator
// opens an academic year in two steps.
//   POST /api/v1/institution/admin/year-openings/preview (institution.admin-year-opening-preview.post)
//   POST /api/v1/institution/admin/year-openings (institution.admin-year-openings.post)
// The HTTP edge only; who may, what is copied and what is a duplicate are the database's
// (server/database/admin-courses.ts, migration 20261222100000). The origin layer checks each POST
// before it gets here. A body the contract does not accept, or the same course chosen twice, is
// 422; an answer outside the contract, or a throw, is 503 and the throw is reported, never a
// partial answer.
import type { IncomingMessage, ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import { adminYearOpeningPreviewPost, adminYearOpeningsPost } from "../../contracts/index.ts";
import {
  type AdminYearOpenings,
  createAdminCourses,
  type WithActor,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import {
  parseJson,
  readBodyWithLimit,
  refuse,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type Route,
} from "../index.ts";

const BODY_TIMEOUT_MS = 5_000;

type RouteContract = Route["contract"];

const REFUSED: ReadonlyMap<string, readonly [number, string]> = new Map([
  ["unauthenticated", [401, "unauthorized"]],
  ["forbidden", [403, "forbidden"]],
  ["not_found", [404, "not_found"]],
  ["conflict", [409, "conflict"]],
  ["invalid", [422, "invalid_input"]],
] as const);

/** The body of a JSON POST as the contract takes it, or undefined once a refusal is sent. */
async function readJsonBody(
  request: IncomingMessage,
  response: ServerResponse,
  contract: RouteContract,
  timeoutMs: number,
): Promise<{ token: string; value: unknown } | undefined> {
  const token = liveSessionTokenFromCookie(request.headers.cookie);
  if (token === undefined) {
    refuse(response, 401, "unauthorized");
    return undefined;
  }
  const types = request.headersDistinct["content-type"];
  if (types?.length !== 1 || types[0]?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    refuse(response, 415, "unsupported_media_type");
    return undefined;
  }
  const raw = await readBodyWithLimit(request, contract.request.maxBodyBytes!, timeoutMs);
  if (!raw.ok) {
    refuse(response, raw.status, raw.reason);
    return undefined;
  }
  const json = parseJson(raw.bytes);
  if (!json.ok) {
    sendProblem(response, 400, "invalid_json");
    return undefined;
  }
  if (!Value.Check(contract.request.body!, json.value)) {
    sendProblem(response, 422, "invalid_input");
    return undefined;
  }
  return { token, value: json.value };
}

/** Sends the answer if the contract's 200 accepts it, else 503 (reported). */
function sendChecked(response: ServerResponse, contract: RouteContract, answer: unknown): void {
  const body = contract.responses.find((r) => r.status === 200)?.body;
  if (body !== undefined && Value.Check(body, answer)) return sendJson(response, 200, answer);
  return unavailable(response, contract, new Error("answer outside the contract"));
}

/** A refusal the route has as its status, else 503 (reported). */
function sendRefusal(
  response: ServerResponse,
  contract: RouteContract,
  status: string,
  refusals: readonly string[],
): void {
  const refused = REFUSED.get(status);
  if (refused !== undefined && refusals.includes(status)) {
    return sendProblem(response, refused[0], refused[1]);
  }
  return unavailable(response, contract, new Error(`unexpected ${status}`));
}

function unavailable(response: ServerResponse, contract: RouteContract, error: unknown): void {
  reportServerError("route", error, requestIdOf(response), contract.id);
  sendProblem(response, 503, "unavailable");
}

export type YearOpeningRouteOptions = {
  /** For tests: a shorter body deadline. */
  readonly timeoutMs?: number;
};

export function createAdminYearOpeningPreviewRoute(
  port: Pick<AdminYearOpenings, "previewYearOpening">,
  options: YearOpeningRouteOptions = {},
): Route {
  const contract = adminYearOpeningPreviewPost;
  return {
    contract,
    async handle(request, response) {
      const timeoutMs = options.timeoutMs ?? BODY_TIMEOUT_MS;
      const input = await readJsonBody(request, response, contract, timeoutMs);
      if (input === undefined) return;
      const { academicYear } = input.value as { academicYear: string };
      try {
        const outcome = await port.previewYearOpening(input.token, academicYear);
        if (outcome.status === "ok") return sendChecked(response, contract, outcome.preview);
        return sendRefusal(response, contract, outcome.status, [
          "unauthenticated",
          "forbidden",
          "invalid",
        ]);
      } catch (error) {
        return unavailable(response, contract, error);
      }
    },
  };
}

export function createAdminYearOpeningsRoute(
  port: Pick<AdminYearOpenings, "openYear">,
  options: YearOpeningRouteOptions = {},
): Route {
  const contract = adminYearOpeningsPost;
  return {
    contract,
    async handle(request, response) {
      const timeoutMs = options.timeoutMs ?? BODY_TIMEOUT_MS;
      const input = await readJsonBody(request, response, contract, timeoutMs);
      if (input === undefined) return;
      const sent = input.value as { academicYear: string; sourceCourseIds: string[] };
      const ids = sent.sourceCourseIds.map((id) => id.toLowerCase());
      if (new Set(ids).size !== ids.length) return sendProblem(response, 422, "invalid_input");
      try {
        const outcome = await port.openYear(input.token, sent.academicYear, ids);
        if (outcome.status === "opened") {
          return sendChecked(response, contract, {
            academicYear: sent.academicYear,
            courses: outcome.courses,
          });
        }
        return sendRefusal(response, contract, outcome.status, [
          "unauthenticated",
          "forbidden",
          "not_found",
          "conflict",
          "invalid",
        ]);
      } catch (error) {
        return unavailable(response, contract, error);
      }
    },
  };
}

/** The two routes over one port. */
export function createYearOpeningRoutes(
  port: Pick<AdminYearOpenings, "previewYearOpening" | "openYear">,
  options: YearOpeningRouteOptions = {},
): Route[] {
  return [
    createAdminYearOpeningPreviewRoute(port, options),
    createAdminYearOpeningsRoute(port, options),
  ];
}

/** The routes over main's application withActor; server/server.ts mounts them. */
export function createYearOpeningRoutesFor(main: { withActor: WithActor }): Route[] {
  return createYearOpeningRoutes(createAdminCourses(main.withActor));
}
