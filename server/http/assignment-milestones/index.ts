// FUN-PLANER-SRV (meduroci-zadatka-ruta; Ductus#2063): the HTTP edge of the milestones of a
// course assignment (teacher.assignment-milestones.get and .put). The edge only, as work-plan:
// a live session cookie (401), an assignment id that is not a UUID is the same 404 as another's
// assignment (C-23), for the write the media type, the bounded body and its shape, then
// server/database/assignment-milestones. The database decides who may (the teacher of the course
// of a course assignment) and whether the deadlines fit: a refusal of the relation is 404, a
// list it refuses 422, a removal of a milestone some work has a state for 409, and nothing is
// written. A throw or an answer outside the contract is 503 and reported. The institution and
// the author come from the session, never from the body.
import type { IncomingMessage, ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import {
  AssignmentMilestones,
  AssignmentMilestonesInput,
  assignmentMilestonesRoutes,
} from "../../contracts/index.ts";
import {
  createAssignmentMilestonesStore,
  type AssignmentMilestoneChange,
  type AssignmentMilestonesAnswer,
  type AssignmentMilestonesStore,
  type WithActor,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie, recordActivity } from "../../session/index.ts";

import {
  NO_TEACHING_RECORD,
  parseJson,
  readBodyWithLimit,
  refuse,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type Route,
  type TeachingRecord,
} from "../index.ts";

const BODY_TIMEOUT_MS = 5_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

type Contract = (typeof assignmentMilestonesRoutes)[number];

/** The status and problem code of a closed refusal of the port. */
function refusalOf(status: Exclude<AssignmentMilestonesAnswer["status"], "ok">) {
  if (status === "unauthenticated") return [401, "unauthorized"] as const;
  if (status === "not_found") return [404, "not_found"] as const;
  if (status === "conflict") return [409, "conflict"] as const;
  if (status === "invalid") return [422, "invalid_input"] as const;
  return [503, "unavailable"] as const;
}

/** PostgreSQL's jsonb refuses U+0000 before the database could judge the text: it is input outside the contract. */
function hasNul(value: unknown): boolean {
  if (typeof value === "string") return value.includes("\u0000");
  if (Array.isArray(value)) return value.some(hasNul);
  if (value !== null && typeof value === "object") return Object.values(value).some(hasNul);
  return false;
}

/** Reads a JSON body under the contract's bound; on refusal the response is sent. */
async function jsonBody(
  request: IncomingMessage,
  response: ServerResponse,
  limit: number,
): Promise<{ ok: true; value: unknown } | { ok: false }> {
  const types = request.headersDistinct["content-type"];
  if (types?.length !== 1 || types[0]?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    refuse(response, 415, "unsupported_media_type");
    return { ok: false };
  }
  const raw = await readBodyWithLimit(request, limit, BODY_TIMEOUT_MS);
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

function routeFor(
  store: AssignmentMilestonesStore,
  withActor: WithActor | undefined,
  contract: Contract,
  recordTeaching: TeachingRecord,
): Route {
  const write = contract.method === "PUT";
  return {
    contract,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      const assignmentId = params?.assignmentId ?? "";
      if (!UUID.test(assignmentId)) {
        return write ? refuse(response, 404, "not_found") : sendProblem(response, 404, "not_found");
      }
      let answer: AssignmentMilestonesAnswer;
      try {
        if (!write) {
          answer = await store.read(token, assignmentId);
        } else {
          const body = await jsonBody(request, response, contract.request.maxBodyBytes ?? 0);
          if (!body.ok) return;
          if (!Value.Check(AssignmentMilestonesInput, body.value) || hasNul(body.value)) {
            return sendProblem(response, 422, "invalid_input");
          }
          const list = (body.value as { milestones: AssignmentMilestoneChange[] }).milestones;
          answer = await store.replace(token, assignmentId, list);
        }
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
        return sendProblem(response, 503, "unavailable");
      }
      if (answer.status !== "ok") {
        if (answer.status === "unavailable") {
          reportServerError(
            "route",
            new Error("assignment milestones unavailable"),
            requestIdOf(response),
            contract.id,
          );
        }
        const [status, code] = refusalOf(answer.status);
        return sendProblem(response, status, code);
      }
      const reply = { milestones: answer.milestones };
      if (!Value.Check(AssignmentMilestones, reply)) {
        reportServerError(
          "route",
          new Error("answer outside the contract"),
          requestIdOf(response),
          contract.id,
        );
        return sendProblem(response, 503, "unavailable");
      }
      sendJson(response, 200, reply);
      // An accepted write counts as activity (session/activity.ts); reads and refusals do not.
      if (write && withActor !== undefined) {
        void recordActivity(token, withActor).catch(() => undefined);
      }
      // KONZ-NASTAVA-SRV: a PUT replaces the milestones with their due dates (a removed
      // milestone takes its per-work dates with it), so it is a change of the assignment's dates.
      if (write) {
        recordTeaching(token, response, "deadline_changed", "assignment", assignmentId);
      }
    },
  };
}

/** The routes over a given port (tests use a fake port). */
export function createAssignmentMilestonesRoutes(
  store: AssignmentMilestonesStore,
  withActor?: WithActor,
  recordTeaching: TeachingRecord = NO_TEACHING_RECORD,
): Route[] {
  return assignmentMilestonesRoutes.map((contract) =>
    routeFor(store, withActor, contract, recordTeaching),
  );
}

/** Both routes over main's application withActor. */
export function createAssignmentMilestonesRoutesFor(
  main: { withActor: WithActor },
  recordTeaching: TeachingRecord = NO_TEACHING_RECORD,
): Route[] {
  return createAssignmentMilestonesRoutes(
    createAssignmentMilestonesStore(main.withActor),
    main.withActor,
    recordTeaching,
  );
}
