// SRV-F4-PM2-R15 (Ductus#2059; plan M5.14b, D-234): the HTTP edge of the plan of
// a work (work.plan.get, work.plan.put). The edge only, as mentorship-follow: a
// live session cookie (401), the work id decoded once by workIdFromPath (one that
// is not a work id is the same 404 as another's work, C-23), for the write the
// media type, the bounded body and its shape, then server/database/work-plan.
// The database decides who may (the student who owns the work); a refusal of the
// relation is 404, a malformed plan 422 and writes nothing. A throw is 503 and
// reported. The plan is never read against the document.
//
// SRV-PLAN-VERZIJA: work.plan.state.get and work.plan.state.put on
// /api/v1/works/{documentId}/plan-state carry the version of the plan. The
// write is accepted only at expectedStateVersion; another version is 409
// conflict, with no plan in the answer. Access is decided before the version,
// so another's work is 404 at any version.
//
// SRV-PLAN-V1-ZATVORI (DAN-622; owner's decision 1. 12., released 12. 12. 2026):
// work.plan.put is closed. It keeps its contract in v1 and its own 401 and 404,
// in that order: no live session is 401, a work id that is not one or a work
// that is not the caller's (the database's read of the relation) is 404, so a
// closed route tells nobody whose work exists (C-23). Only then 410
// route_retired, the shared error of a retired route. The body is never read
// and nothing is written; the connection closes. The plan is written only
// through work.plan.state.put.
import type { IncomingMessage, ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import {
  isWorkId,
  ROUTE_RETIRED,
  workIdFromPath,
  workPlanRoutes,
  WorkPlanVersionedInput,
} from "../../contracts/index.ts";
import {
  createWorkPlanStore,
  type VersionedWorkPlanAnswer,
  type WithActor,
  type WorkPlanAnswer,
  type WorkPlanInput as PlanInput,
  type WorkPlanStore,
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

type Contract = (typeof workPlanRoutes)[number];

/** Answers a closed refusal of the port with its status and problem code. */
function refusalOf(
  response: ServerResponse,
  status: Exclude<VersionedWorkPlanAnswer["status"], "ok">,
): void {
  if (status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
  if (status === "conflict") return sendProblem(response, 409, "conflict");
  if (status === "not_found") return sendProblem(response, 404, "not_found");
  if (status === "invalid") return sendProblem(response, 422, "invalid_input");
  return sendProblem(response, 503, "unavailable");
}

type Body = { ok: true; value: unknown } | { ok: false };

/** Reads a JSON body under the contract's bound; on refusal the response is sent. */
async function jsonBody(
  request: IncomingMessage,
  response: ServerResponse,
  contract: Contract,
): Promise<Body> {
  const types = request.headersDistinct["content-type"];
  if (types?.length !== 1 || types[0]?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    refuse(response, 415, "unsupported_media_type");
    return { ok: false };
  }
  const raw = await readBodyWithLimit(
    request,
    (contract.request as { maxBodyBytes?: number }).maxBodyBytes ?? 0,
    BODY_TIMEOUT_MS,
  );
  if (!raw.ok) {
    refuse(response, raw.status, raw.reason);
    return { ok: false };
  }
  const json = parseJson(raw.bytes);
  if (!json.ok) {
    sendProblem(response, 400, "invalid_json");
    return { ok: false };
  }
  return { ok: true, value: json.value };
}

async function answer(
  response: ServerResponse,
  contract: Contract,
  call: () => Promise<WorkPlanAnswer | VersionedWorkPlanAnswer>,
): Promise<void> {
  try {
    const result = await call();
    if (result.status === "ok") return sendJson(response, 200, result.plan);
    return refusalOf(response, result.status);
  } catch (error) {
    reportServerError("route", error, requestIdOf(response), contract.id);
    return sendProblem(response, 503, "unavailable");
  }
}

/**
 * The closed work.plan.put: the relation first (401, 404, 503 as the read
 * answers them), then 410 route_retired. The unread body closes the connection.
 */
async function retired(
  response: ServerResponse,
  contract: Contract,
  relation: () => Promise<WorkPlanAnswer>,
): Promise<void> {
  try {
    const result = await relation();
    if (result.status === "ok") {
      return refuse(response, ROUTE_RETIRED.error.status, ROUTE_RETIRED.error.code);
    }
    if (result.status === "unauthenticated") return refuse(response, 401, "unauthorized");
    if (result.status === "not_found") return refuse(response, 404, "not_found");
    return refuse(response, 503, "unavailable");
  } catch (error) {
    reportServerError("route", error, requestIdOf(response), contract.id);
    return refuse(response, 503, "unavailable");
  }
}

function routeFor(plans: WorkPlanStore, contract: Contract): Route {
  const write = contract.method !== "GET";
  return {
    contract,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) {
        return write
          ? refuse(response, 401, "unauthorized")
          : sendProblem(response, 401, "unauthorized");
      }
      const documentId = workIdFromPath(params?.documentId ?? "");
      if (documentId === null || !isWorkId(documentId)) {
        return write ? refuse(response, 404, "not_found") : sendProblem(response, 404, "not_found");
      }
      const versioned =
        contract.id === "work.plan.state.get" || contract.id === "work.plan.state.put";
      if (contract.method === "GET") {
        return answer(response, contract, () =>
          versioned ? plans.readVersioned(token, documentId) : plans.read(token, documentId),
        );
      }
      if (!versioned) return retired(response, contract, () => plans.read(token, documentId));
      const body = await jsonBody(request, response, contract);
      if (!body.ok) return;
      if (!Value.Check(WorkPlanVersionedInput, body.value)) {
        return sendProblem(response, 422, "invalid_input");
      }
      const { question, purposes, terms, dues, expectedStateVersion } = body.value as PlanInput & {
        expectedStateVersion: string;
      };
      // SRV-ED-ROKOVI: without dues the deadlines kept stay; the database checks each day.
      return answer(response, contract, () =>
        plans.writeVersioned(
          token,
          documentId,
          { question, purposes, terms, dues },
          expectedStateVersion,
        ),
      );
    },
  };
}

/** The routes over a given port (tests use a fake port). */
export function createWorkPlanRoutes(plans: WorkPlanStore): Route[] {
  return workPlanRoutes.map((contract) => routeFor(plans, contract));
}

/** The four routes over main's application withActor. */
export function createWorkPlanRoutesFor(main: { withActor: WithActor }): Route[] {
  return createWorkPlanRoutes(createWorkPlanStore(main.withActor));
}
