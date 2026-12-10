// KOL-SILABUS-SRV (Ductus#2064, order "NALOG wnfkol-silabus-srv"): the syllabus of a course.
//   GET /api/v1/student/courses/{courseId}/syllabus   (student.course-syllabus.get)
//   GET /api/v1/teacher/courses/{courseId}/syllabus   (teacher.course-syllabus.get)
//   PUT /api/v1/teacher/courses/{courseId}/syllabus   (teacher.course-syllabus.put)
//
// The session decides who asks; the database decides the relation (C-23). A student reads only the
// course they are an open member of (everyone else, a teacher included, reads 404); the teacher's
// read and write are for the open holder or a member of the teaching team (anyone else of the
// institution 403, a course outside it, an unknown and a malformed id 404). A body outside the
// contract, or hours outside the bound the contract states in words, is 422 before anything is
// read; the database checks again and its refusal is 422 too. A cross-site GET is 403 before
// anything is read; the PUT passes the router's mutation guard first. Every answer is checked
// against its contract before it leaves; one outside it is 503 and reported.
import type { ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import { ROUTES } from "../../contracts/index.ts";
import {
  type CourseSyllabusPort,
  type CourseSyllabusResult,
  createCourseSyllabusPort,
  type SyllabusInput,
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

function contractOf(id: string) {
  const contract = ROUTES.find((route) => route.id === id);
  const body = contract?.responses.find((response) => response.status === 200)?.body;
  if (contract === undefined || body === undefined) throw new Error(`no contract ${id}`);
  return { contract, body };
}
const STUDENT_READ = contractOf("student.course-syllabus.get");
const TEACHER_READ = contractOf("teacher.course-syllabus.get");
const WRITE = contractOf("teacher.course-syllabus.put");

/** Hours 0 to 2000 with at most two decimals, or null (the bound the contract states in words). */
export function hoursWithinBounds(input: SyllabusInput): boolean {
  return input.units.every(
    ({ hours }) =>
      hours === null ||
      (hours >= 0 && hours <= 2000 && Math.abs(hours * 100 - Math.round(hours * 100)) < 1e-6),
  );
}

const idOf = (segment: string | undefined) =>
  segment !== undefined && UUID.test(segment) ? segment.toLowerCase() : null;

/** The outcome on the wire: 401, 403, 404, 422, else the checked answer. */
function send(
  response: ServerResponse,
  { contract, body }: typeof STUDENT_READ,
  result: CourseSyllabusResult,
): void {
  switch (result.status) {
    case "unauthorized":
      return sendProblem(response, 401, "unauthorized");
    case "forbidden":
      return sendProblem(response, 403, "forbidden");
    case "not_found":
      return sendProblem(response, 404, "not_found");
    case "invalid_input":
      return sendProblem(response, 422, "invalid_input");
  }
  const answer = { courseId: result.courseId, syllabus: result.syllabus };
  if (Value.Check(body, answer)) return sendJson(response, 200, answer);
  reportServerError(
    "route",
    new Error("answer outside the contract"),
    requestIdOf(response),
    contract.id,
  );
  sendProblem(response, 503, "unavailable");
}

async function guarded(
  response: ServerResponse,
  id: string,
  run: () => Promise<void>,
): Promise<void> {
  try {
    await run();
  } catch (error) {
    reportServerError("route", error, requestIdOf(response), id);
    sendProblem(response, 503, "unavailable");
  }
}

function reader(
  contract: typeof STUDENT_READ,
  read: (token: string, courseId: string) => Promise<CourseSyllabusResult>,
): Route {
  return {
    contract: contract.contract,
    async handle(request, response, params) {
      const site = request.headersDistinct["sec-fetch-site"];
      if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
        return sendProblem(response, 403, "forbidden");
      }
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const courseId = idOf(params?.courseId);
      if (courseId === null) return sendProblem(response, 404, "not_found");
      await guarded(response, contract.contract.id, async () =>
        send(response, contract, await read(token, courseId)),
      );
    },
  };
}

export function createCourseSyllabusRoutes(port: CourseSyllabusPort): Route[] {
  return [
    reader(STUDENT_READ, (token, courseId) => port.readAsStudent(token, courseId)),
    reader(TEACHER_READ, (token, courseId) => port.readAsTeacher(token, courseId)),
    {
      contract: WRITE.contract,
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
        const raw = await readBodyWithLimit(
          request,
          WRITE.contract.request.maxBodyBytes!,
          BODY_TIMEOUT_MS,
        );
        if (!raw.ok) return refuse(response, raw.status, raw.reason);
        const json = parseJson(raw.bytes);
        if (!json.ok) return sendProblem(response, 400, "invalid_json");
        if (
          !Value.Check(WRITE.contract.request.body!, json.value) ||
          !hoursWithinBounds(json.value as SyllabusInput)
        ) {
          return sendProblem(response, 422, "invalid_input");
        }
        const courseId = idOf(params?.courseId);
        if (courseId === null) return sendProblem(response, 404, "not_found");
        const syllabus = json.value as SyllabusInput;
        await guarded(response, WRITE.contract.id, async () =>
          send(response, WRITE, await port.write(token, courseId, syllabus)),
        );
      },
    },
  ];
}

/** The routes over main's application withActor. */
export function createCourseSyllabusRoutesFor(main: { withActor: WithActor }): Route[] {
  return createCourseSyllabusRoutes(createCourseSyllabusPort(main.withActor));
}
