// FAK-15-SRV (Ductus#2080): the administrator reads and sets which faculty (unit) runs a course.
//   GET /api/v1/institution/admin/course-units (institution.admin-course-units.get)
//   PUT /api/v1/institution/admin/courses/{courseId}/unit (institution.admin-course-unit.put)
// The HTTP edge only; who may, which units there are and until when a decided one can be corrected
// are the database's (server/database/course-units). A malformed, foreign or unknown course is the
// same 404 (C-23); a body or a query the contract does not accept is 422; an answer outside the
// contract, or a throw, is 503 and the throw is reported.
import type { ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import { adminCourseUnitPut, adminCourseUnitsGet } from "../../contracts/index.ts";
import {
  type CourseUnitChange,
  type CourseUnits,
  createCourseUnits,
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
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

type Refused = Exclude<CourseUnitChange["status"], "written">;
const REFUSED: ReadonlyMap<Refused, number> = new Map([
  ["unauthorized", 401],
  ["forbidden", 403],
  ["not_found", 404],
  ["conflict", 409],
  ["invalid_input", 422],
]);

function refused(response: ServerResponse, status: Refused): void {
  sendProblem(response, REFUSED.get(status)!, status);
}

/** Sends the answer the contract accepts; anything else is a reported 503. */
function sendChecked(response: ServerResponse, contract: Route["contract"], answer: unknown): void {
  if (Value.Check(contract.responses[0]!.body!, answer)) return sendJson(response, 200, answer);
  return unavailable(response, contract, new Error("answer outside the contract"));
}

function unavailable(response: ServerResponse, contract: Route["contract"], error: unknown): void {
  reportServerError("route", error, requestIdOf(response), contract.id);
  sendProblem(response, 503, "unavailable");
}

function createAdminCourseUnitsRoute(port: CourseUnits): Route {
  const contract = adminCourseUnitsGet;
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
      const query = new URLSearchParams(queryAt >= 0 ? target.slice(queryAt + 1) : "");
      const academicYear = query.get("academicYear");
      if (query.size !== 1 || !Value.Check(contract.request.query!, { academicYear })) {
        return sendProblem(response, 422, "invalid_input");
      }
      try {
        const result = await port.list(token, academicYear!);
        if (result.status !== "ok") return refused(response, result.status);
        const { units, universityMayRun, courses } = result;
        return sendChecked(response, contract, { academicYear, units, universityMayRun, courses });
      } catch (error) {
        return unavailable(response, contract, error);
      }
    },
  };
}

function createAdminCourseUnitRoute(port: CourseUnits): Route {
  const contract = adminCourseUnitPut;
  return {
    contract,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      const types = request.headersDistinct["content-type"];
      if (
        types?.length !== 1 ||
        types[0]?.split(";")[0]?.trim().toLowerCase() !== "application/json"
      ) {
        return refuse(response, 415, "unsupported_media_type");
      }
      const raw = await readBodyWithLimit(request, contract.request.maxBodyBytes!, BODY_TIMEOUT_MS);
      if (!raw.ok) return refuse(response, raw.status, raw.reason);
      const json = parseJson(raw.bytes);
      if (!json.ok) return sendProblem(response, 400, "invalid_json");
      if (!Value.Check(contract.request.body!, json.value)) {
        return sendProblem(response, 422, "invalid_input");
      }
      const { unitId, runByUniversity } = json.value as {
        unitId: string | null;
        runByUniversity: boolean;
      };
      if ((unitId === null) !== runByUniversity) return sendProblem(response, 422, "invalid_input");
      const courseId = (params?.courseId ?? "").toLowerCase();
      if (!UUID.test(courseId)) return sendProblem(response, 404, "not_found");
      try {
        const result = await port.set(token, courseId, unitId, runByUniversity);
        if (result.status !== "written") return refused(response, result.status);
        return sendChecked(response, contract, { courseId, unitId, runByUniversity });
      } catch (error) {
        return unavailable(response, contract, error);
      }
    },
  };
}

/** Both routes over one port. */
export function createCourseUnitRoutes(port: CourseUnits): Route[] {
  return [createAdminCourseUnitsRoute(port), createAdminCourseUnitRoute(port)];
}

/** The routes over main's application withActor; server/server.ts mounts them. */
export function createCourseUnitRoutesFor(main: { withActor: WithActor }): Route[] {
  return createCourseUnitRoutes(createCourseUnits(main.withActor));
}
