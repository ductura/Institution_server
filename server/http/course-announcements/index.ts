// NF-N-OBJAVA-SRV nf-n-objava-srv (Ductus#2064): announcements of a teacher to a whole course or to
// one seminar group of it. Migration 20261222000000, port ../../database/course-announcements.
//
//   POST /api/v1/teacher/courses/{courseId}/announcements   teacher.course-announcements.post
//   GET  /api/v1/teacher/courses/{courseId}/announcements   teacher.course-announcements.get
//   GET  /api/v1/student/courses/{courseId}/announcements   student.course-announcements.get
//
// The session decides who asks; the database decides the relation (C-23): a foreign course, a
// student on the teacher side and a teacher on the student side read the same 404. A body outside
// the contract is 422 before anything is read or written; the write passes the router's mutation
// guard first. A cross-site GET is 403 before anything is read. Every JSON answer is checked
// against its contract before it leaves; one outside it is 503 and reported.
import type { IncomingMessage, ServerResponse } from "node:http";

import type { TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";

import {
  studentCourseAnnouncementsGet,
  teacherCourseAnnouncementsGet,
  teacherCourseAnnouncementsPost,
} from "../../contracts/index.ts";
import {
  type CourseAnnouncementDraft,
  type CourseAnnouncementPostResult,
  type CourseAnnouncementsPort,
  type CourseAnnouncementsResult,
  createCourseAnnouncementsPort,
  type WithActor,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";
import {
  parseJson,
  readBodyWithLimit,
  refuse,
  reportServerError,
  requestIdOf,
  type Route,
  sendJson,
  sendProblem,
} from "../index.ts";

const BODY_TIMEOUT_MS = 10_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

const idOf = (value: string | null | undefined): string | null =>
  value !== null && value !== undefined && UUID.test(value) ? value.toLowerCase() : null;

/** A GET from another site is refused before anything is read; a navigation (none) is allowed. */
function crossSite(request: IncomingMessage): boolean {
  const site = request.headersDistinct["sec-fetch-site"];
  return (
    site !== undefined && (site.length !== 1 || (site[0] !== "same-origin" && site[0] !== "none"))
  );
}

function bodyOf(
  contract: { responses: readonly { status: number; body?: TSchema }[] },
  status: number,
): TSchema {
  const body = contract.responses.find((response) => response.status === status)?.body;
  if (body === undefined) throw new Error("no answer schema");
  return body;
}
const PAGE_BODY = bodyOf(teacherCourseAnnouncementsGet, 200);
const CREATED_BODY = bodyOf(teacherCourseAnnouncementsPost, 201);

function refusalSent(
  response: ServerResponse,
  result: CourseAnnouncementsResult | CourseAnnouncementPostResult,
): boolean {
  switch (result.status) {
    case "unauthorized":
      sendProblem(response, 401, "unauthorized");
      return true;
    case "forbidden":
      sendProblem(response, 403, "forbidden");
      return true;
    case "not_found":
      sendProblem(response, 404, "not_found");
      return true;
    case "invalid_input":
      sendProblem(response, 422, "invalid_input");
      return true;
    default:
      return false;
  }
}

function outside(response: ServerResponse, id: string): void {
  reportServerError("route", new Error("answer outside the contract"), requestIdOf(response), id);
  sendProblem(response, 503, "unavailable");
}

async function guarded(response: ServerResponse, id: string, run: () => Promise<void>) {
  try {
    await run();
  } catch (error) {
    reportServerError("route", error, requestIdOf(response), id);
    sendProblem(response, 503, "unavailable");
  }
}

export function createCourseAnnouncementsRoutes(port: CourseAnnouncementsPort): Route[] {
  const readRoute = (
    contract: typeof teacherCourseAnnouncementsGet | typeof studentCourseAnnouncementsGet,
    read: CourseAnnouncementsPort["readAsTeacher"],
  ): Route => ({
    contract,
    async handle(request, response, params) {
      if (crossSite(request)) return sendProblem(response, 403, "forbidden");
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const courseId = idOf(params?.courseId);
      if (courseId === null) return sendProblem(response, 404, "not_found");
      const query = new URLSearchParams((request.url ?? "").split("?").slice(1).join("?"));
      const rawBefore = query.get("before");
      if (
        query.size > Number(rawBefore !== null) ||
        (rawBefore !== null && !UUID.test(rawBefore))
      ) {
        return sendProblem(response, 422, "invalid_input");
      }
      await guarded(response, contract.id, async () => {
        const result = await read(token, courseId, idOf(rawBefore));
        if (refusalSent(response, result)) return;
        if (result.status !== "read") return;
        if (Value.Check(PAGE_BODY, result.page)) return sendJson(response, 200, result.page);
        outside(response, contract.id);
      });
    },
  });

  const post: Route = {
    contract: teacherCourseAnnouncementsPost,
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
        teacherCourseAnnouncementsPost.request.maxBodyBytes!,
        BODY_TIMEOUT_MS,
      );
      if (!raw.ok) return refuse(response, raw.status, raw.reason);
      const json = parseJson(raw.bytes);
      if (!json.ok) return sendProblem(response, 400, "invalid_json");
      if (!Value.Check(teacherCourseAnnouncementsPost.request.body!, json.value)) {
        return sendProblem(response, 422, "invalid_input");
      }
      const input = json.value as {
        title: string;
        body: string;
        groupId?: string | null;
        correctsId?: string | null;
        requestKey?: string;
      };
      const courseId = idOf(params?.courseId);
      if (courseId === null) return sendProblem(response, 404, "not_found");
      const draft: CourseAnnouncementDraft = {
        title: input.title,
        body: input.body,
        groupId: idOf(input.groupId),
        correctsId: idOf(input.correctsId),
        ...(input.requestKey === undefined ? {} : { requestKey: input.requestKey.toLowerCase() }),
      };
      await guarded(response, teacherCourseAnnouncementsPost.id, async () => {
        const result = await port.post(token, courseId, draft);
        if (refusalSent(response, result)) return;
        if (result.status !== "created") return;
        const answer = { announcement: result.announcement };
        if (Value.Check(CREATED_BODY, answer)) return sendJson(response, 201, answer);
        outside(response, teacherCourseAnnouncementsPost.id);
      });
    },
  };

  return [
    post,
    readRoute(teacherCourseAnnouncementsGet, (...a) => port.readAsTeacher(...a)),
    readRoute(studentCourseAnnouncementsGet, (...a) => port.readAsStudent(...a)),
  ];
}

/** The routes over main's application withActor. */
export function createCourseAnnouncementsRoutesFor(main: { withActor: WithActor }): Route[] {
  return createCourseAnnouncementsRoutes(createCourseAnnouncementsPort(main.withActor));
}
