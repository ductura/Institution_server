// NAS-KOLEGIJ-SRV (Ductus#2063; owner decision of 30 Nov 2026): a teacher opens a course as a
// fallback, and the institution's administrator lists and resolves the opened courses.
//   POST /api/v1/teacher/course-openings (teacher.course-openings.post)
//   GET  /api/v1/institution/admin/course-openings (institution.admin-course-openings.get)
//   POST /api/v1/institution/admin/course-openings/{courseId}/resolution
//        (institution.admin-course-opening-resolution.post)
//   POST /api/v1/institution/admin/courses/{courseId}/handover
//        (institution.admin-course-handover.post; ARH-D4, decision O8)
// The HTTP edge only; who may and what is a duplicate are the database's
// (server/database/course-openings, migration 20261221280000). The origin layer checks each POST
// before it gets here. A malformed, foreign or unknown course is the same 404 (C-23); a body the
// contract does not accept is 422; an answer outside the contract, or a throw, is 503 and the
// throw is reported, never a partial answer.
import type { ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import {
  adminCourseHandoverPost,
  adminCourseOpeningResolutionPost,
  adminCourseOpeningsGet,
  COURSE_OPENINGS_PAGE,
  teacherCourseOpeningsPost,
} from "../../contracts/index.ts";
import {
  createCourseOpenings,
  type CourseOpeningInput,
  type CourseOpeningResolution,
  type CourseOpenings,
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

type RouteContract = Route["contract"];

const REFUSED: ReadonlyMap<string, readonly [number, string]> = new Map([
  ["unauthorized", [401, "unauthorized"]],
  ["forbidden", [403, "forbidden"]],
  ["not_found", [404, "not_found"]],
  ["conflict", [409, "conflict"]],
  ["invalid_input", [422, "invalid_input"]],
] as const);

/** The body of a JSON POST as the contract takes it, or undefined once a refusal is sent. */
async function readJsonBody(
  request: Parameters<Route["handle"]>[0],
  response: ServerResponse,
  contract: RouteContract,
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
  const raw = await readBodyWithLimit(request, contract.request.maxBodyBytes!, BODY_TIMEOUT_MS);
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

/** Sends the answer if the contract's response of that status accepts it; false otherwise. */
function sendChecked(
  response: ServerResponse,
  contract: RouteContract,
  status: number,
  answer: unknown,
): boolean {
  const body = contract.responses.find((r) => r.status === status)?.body;
  if (body === undefined || !Value.Check(body, answer)) return false;
  sendJson(response, status, answer);
  return true;
}

function unavailable(response: ServerResponse, contract: RouteContract, error: unknown): void {
  reportServerError("route", error, requestIdOf(response), contract.id);
  sendProblem(response, 503, "unavailable");
}

const outside = () => new Error("answer outside the contract");

export function createTeacherCourseOpeningRoute(port: CourseOpenings): Route {
  const contract = teacherCourseOpeningsPost;
  return {
    contract,
    async handle(request, response) {
      const input = await readJsonBody(request, response, contract);
      if (input === undefined) return;
      const sent = input.value as CourseOpeningInput;
      try {
        const result = await port.open(input.token, sent);
        if (result.status === "created") {
          const answer = {
            outcome: "created",
            courseId: result.courseId,
            name: result.name,
            academicYear: result.academicYear,
            enrollmentCode: result.enrollmentCode,
            enrollmentCodeValidUntil: result.enrollmentCodeValidUntil,
          };
          if (sendChecked(response, contract, 201, answer)) return;
          return unavailable(response, contract, outside());
        }
        if (result.status === "existing") {
          const answer = {
            outcome: "existing",
            courseId: result.courseId,
            name: result.name,
            academicYear: result.academicYear,
            isMember: result.isMember,
          };
          if (sendChecked(response, contract, 200, answer)) return;
          return unavailable(response, contract, outside());
        }
        // ZD404 and ZD409 are not this function's; anything else is a fault.
        const refused = REFUSED.get(result.status);
        if (
          refused !== undefined &&
          result.status !== "not_found" &&
          result.status !== "conflict"
        ) {
          return sendProblem(response, refused[0], refused[1]);
        }
        return unavailable(response, contract, new Error(`unexpected ${result.status}`));
      } catch (error) {
        return unavailable(response, contract, error);
      }
    },
  };
}

export function createAdminCourseOpeningsRoute(port: CourseOpenings): Route {
  const contract = adminCourseOpeningsGet;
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
      if (queryAt >= 0 && new URLSearchParams(target.slice(queryAt + 1)).size > 0) {
        return sendProblem(response, 422, "invalid_input");
      }
      try {
        const result = await port.list(token, COURSE_OPENINGS_PAGE);
        if (result.status === "ok") {
          const answer = { courses: result.courses, truncated: result.truncated };
          if (sendChecked(response, contract, 200, answer)) return;
          return unavailable(response, contract, outside());
        }
        if (result.status === "unauthorized" || result.status === "forbidden") {
          const [status, code] = REFUSED.get(result.status)!;
          return sendProblem(response, status, code);
        }
        return unavailable(response, contract, new Error(`unexpected ${result.status}`));
      } catch (error) {
        return unavailable(response, contract, error);
      }
    },
  };
}

export function createAdminCourseOpeningResolutionRoute(port: CourseOpenings): Route {
  const contract = adminCourseOpeningResolutionPost;
  return {
    contract,
    async handle(request, response, params) {
      const input = await readJsonBody(request, response, contract);
      if (input === undefined) return;
      const sent = input.value as {
        resolution: CourseOpeningResolution;
        targetCourseId: string | null;
      };
      if ((sent.resolution === "kept") !== (sent.targetCourseId === null)) {
        return sendProblem(response, 422, "invalid_input");
      }
      const courseId = params?.courseId ?? "";
      if (!UUID.test(courseId)) return sendProblem(response, 404, "not_found");
      try {
        const result = await port.resolve(
          input.token,
          courseId.toLowerCase(),
          sent.resolution,
          sent.targetCourseId === null ? null : sent.targetCourseId.toLowerCase(),
        );
        if (result.status === "resolved") {
          const answer = { courseId: courseId.toLowerCase(), resolution: result.resolution };
          if (sendChecked(response, contract, 200, answer)) return;
          return unavailable(response, contract, outside());
        }
        const [status, code] = REFUSED.get(result.status)!;
        return sendProblem(response, status, code);
      } catch (error) {
        return unavailable(response, contract, error);
      }
    },
  };
}

export function createAdminCourseHandoverRoute(port: CourseOpenings): Route {
  const contract = adminCourseHandoverPost;
  return {
    contract,
    async handle(request, response, params) {
      const input = await readJsonBody(request, response, contract);
      if (input === undefined) return;
      const sent = input.value as { holderId: string; expectedHolderId: string | null };
      const holderId = sent.holderId.toLowerCase();
      const courseId = params?.courseId ?? "";
      if (!UUID.test(courseId)) return sendProblem(response, 404, "not_found");
      try {
        const result = await port.handOver(
          input.token,
          courseId.toLowerCase(),
          holderId,
          sent.expectedHolderId?.toLowerCase() ?? null,
        );
        if (result.status === "handed_over" || result.status === "already_holder") {
          const answer = {
            courseId: courseId.toLowerCase(),
            holderId,
            handedOver: result.status === "handed_over",
          };
          if (sendChecked(response, contract, 200, answer)) return;
          return unavailable(response, contract, outside());
        }
        const refused = REFUSED.get(result.status);
        if (refused !== undefined) return sendProblem(response, refused[0], refused[1]);
        return unavailable(response, contract, new Error(`unexpected ${result.status}`));
      } catch (error) {
        return unavailable(response, contract, error);
      }
    },
  };
}

/** The four routes over one port. */
export function createCourseOpeningRoutes(port: CourseOpenings): Route[] {
  return [
    createTeacherCourseOpeningRoute(port),
    createAdminCourseOpeningsRoute(port),
    createAdminCourseOpeningResolutionRoute(port),
    createAdminCourseHandoverRoute(port),
  ];
}

/** The routes over main's application withActor; server/server.ts mounts them. */
export function createCourseOpeningRoutesFor(main: { withActor: WithActor }): Route[] {
  return createCourseOpeningRoutes(createCourseOpenings(main.withActor));
}
