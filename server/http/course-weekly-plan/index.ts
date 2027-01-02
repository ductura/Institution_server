// NF-KOL-TJEDNI-SRV kol-tjedni-plan-srv (Ductus#2064; Daniel 7 Dec 2026): the weekly plan of a
// course. Migration 20261221940000, port ../../database/course-weekly-plan.
//
//   GET    /api/v1/teacher/courses/{courseId}/weekly-plan                          teacher.course-weekly-plan.get
//   PUT    /api/v1/teacher/courses/{courseId}/weekly-plan/weeks/{weekNumber}       teacher.course-week.put
//   POST   /api/v1/teacher/courses/{courseId}/weekly-plan/weeks/{weekNumber}/materials
//                                                                                  teacher.course-week-materials.post
//   DELETE /api/v1/teacher/courses/{courseId}/weekly-plan/materials/{materialId}   teacher.course-week-materials.delete
//   GET    /api/v1/student/courses/{courseId}/weekly-plan                          student.course-weekly-plan.get
//   GET    /api/v1/courses/{courseId}/weekly-plan/materials/{materialId}           course.weekly-plan-material.get
//
// The session decides who asks; the database decides the relation (C-23). A body outside the
// contract is 422 before anything is read; a file whose name and bytes do not agree is 422 before
// anything is stored. A cross-site GET is 403 before anything is read; the writes pass the
// router's mutation guard first. Every JSON answer is checked against its contract before it
// leaves; one outside it is 503 and reported. The bytes of a file are checked against their
// record (length and SHA-256) before they are served.
import { createHash, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

import type { TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";

import {
  COURSE_WEEK_MATERIAL_MAX_BYTES,
  courseWeeklyPlanMaterialGet,
  studentCourseWeeklyPlanGet,
  teacherCourseWeekMaterialDelete,
  teacherCourseWeekMaterialPost,
  teacherCourseWeekPut,
  teacherCourseWeeklyPlanGet,
} from "../../contracts/index.ts";
import {
  type CourseWeekInput,
  type CourseWeeklyPlanPort,
  type CourseWeeklyPlanResult,
  createCourseWeeklyPlanPort,
  type WithActor,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";
import { type AttachmentStorage, attachmentStorage } from "../attachments/index.ts";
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

import { attachmentDisposition, materialMediaType } from "./file-type.ts";

const BODY_TIMEOUT_MS = 10_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

const idOf = (value: string | undefined): string | null =>
  value !== undefined && UUID.test(value) ? value.toLowerCase() : null;
const weekOf = (value: string | undefined): number | null => {
  if (value === undefined || !/^[1-9][0-9]?$/u.test(value)) return null;
  const week = Number(value);
  return week <= 60 ? week : null;
};
/** A real calendar date of the form YYYY-MM-DD between 2000 and 2999. */
const realDate = (value: string | null): boolean => {
  if (value === null) return true;
  const date = new Date(`${value}T00:00:00.000Z`);
  return (
    !Number.isNaN(date.getTime()) &&
    date.toISOString().slice(0, 10) === value &&
    value >= "2000-01-01" &&
    value <= "2999-12-31"
  );
};
const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

/** A GET from another site is refused before anything is read; a navigation (none) is allowed. */
function crossSite(request: IncomingMessage): boolean {
  const site = request.headersDistinct["sec-fetch-site"];
  return (
    site !== undefined && (site.length !== 1 || (site[0] !== "same-origin" && site[0] !== "none"))
  );
}

function okBody(contract: { responses: readonly { status: number; body?: TSchema }[] }): TSchema {
  const body = contract.responses.find((response) => response.status === 200)?.body;
  if (body === undefined) throw new Error("no answer schema");
  return body;
}
const PLAN_BODY = okBody(teacherCourseWeeklyPlanGet);

function send(response: ServerResponse, id: string, result: CourseWeeklyPlanResult): void {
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
  if (Value.Check(PLAN_BODY, result.plan)) return sendJson(response, 200, result.plan);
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

/** The JSON body of a write, checked against its contract; undefined when an answer was sent. */
async function jsonBody(
  request: IncomingMessage,
  response: ServerResponse,
  contract: { request: { maxBodyBytes?: number; body?: TSchema } },
): Promise<unknown> {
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
  return json.value;
}

type MaterialBody = {
  kind: "presentation" | "literature";
  title: string;
  fileName: string | null;
  fileBase64: string | null;
  url: string | null;
  requestKey?: string;
};

export function createCourseWeeklyPlanRoutes(
  port: CourseWeeklyPlanPort,
  storage: AttachmentStorage,
): Route[] {
  const readRoute = (
    contract: typeof teacherCourseWeeklyPlanGet | typeof studentCourseWeeklyPlanGet,
    read: (token: string, courseId: string) => Promise<CourseWeeklyPlanResult>,
  ): Route => ({
    contract,
    async handle(request, response, params) {
      if (crossSite(request)) return sendProblem(response, 403, "forbidden");
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const courseId = idOf(params?.courseId);
      if (courseId === null) return sendProblem(response, 404, "not_found");
      await guarded(response, contract.id, async () =>
        send(response, contract.id, await read(token, courseId)),
      );
    },
  });

  const putWeek: Route = {
    contract: teacherCourseWeekPut,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      const body = await jsonBody(request, response, teacherCourseWeekPut);
      if (body === undefined) return;
      const week = body as CourseWeekInput;
      if (!realDate(week.startsOn)) return sendProblem(response, 422, "invalid_input");
      const courseId = idOf(params?.courseId);
      const weekNumber = weekOf(params?.weekNumber);
      if (courseId === null || weekNumber === null) return sendProblem(response, 404, "not_found");
      await guarded(response, teacherCourseWeekPut.id, async () =>
        send(
          response,
          teacherCourseWeekPut.id,
          await port.writeWeek(token, courseId, weekNumber, {
            title: week.title,
            startsOn: week.startsOn,
            note: week.note,
            assignmentIds: week.assignmentIds.map((id) => id.toLowerCase()),
          }),
        ),
      );
    },
  };

  const postMaterial: Route = {
    contract: teacherCourseWeekMaterialPost,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      const body = (await jsonBody(request, response, teacherCourseWeekMaterialPost)) as
        MaterialBody | undefined;
      if (body === undefined) return;
      const courseId = idOf(params?.courseId);
      const weekNumber = weekOf(params?.weekNumber);
      if (courseId === null || weekNumber === null) return sendProblem(response, 404, "not_found");
      const id = teacherCourseWeekMaterialPost.id;
      if (body.fileName === null && body.fileBase64 === null && body.url !== null) {
        return guarded(response, id, async () =>
          send(
            response,
            id,
            await port.addMaterial(
              token,
              courseId,
              weekNumber,
              {
                kind: body.kind,
                title: body.title,
                url: body.url!,
                requestKey: body.requestKey?.toLowerCase(),
              },
              async () => {},
            ),
          ),
        );
      }
      if (body.fileName === null || body.fileBase64 === null || body.url !== null) {
        return sendProblem(response, 422, "invalid_input");
      }
      const bytes = Buffer.from(body.fileBase64, "base64");
      if (bytes.toString("base64") !== body.fileBase64) {
        return sendProblem(response, 422, "invalid_input");
      }
      if (bytes.length > COURSE_WEEK_MATERIAL_MAX_BYTES) {
        return sendProblem(response, 413, "body_too_large");
      }
      const mediaType = materialMediaType(body.fileName, bytes);
      if (mediaType === "too_large") return sendProblem(response, 413, "body_too_large");
      if (mediaType === undefined) return sendProblem(response, 422, "invalid_input");
      const storageRef = randomUUID();
      return guarded(response, id, async () =>
        send(
          response,
          id,
          await port.addMaterial(
            token,
            courseId,
            weekNumber,
            {
              kind: body.kind,
              title: body.title,
              requestKey: body.requestKey?.toLowerCase(),
              file: {
                fileName: body.fileName!,
                mediaType,
                byteSize: bytes.length,
                sha256: sha256(bytes),
                storageRef,
              },
            },
            () => storage.put(storageRef, bytes),
          ),
        ),
      );
    },
  };

  const deleteMaterial: Route = {
    contract: teacherCourseWeekMaterialDelete,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      const courseId = idOf(params?.courseId);
      const materialId = idOf(params?.materialId);
      if (courseId === null || materialId === null) return sendProblem(response, 404, "not_found");
      await guarded(response, teacherCourseWeekMaterialDelete.id, async () =>
        send(
          response,
          teacherCourseWeekMaterialDelete.id,
          await port.removeMaterial(token, courseId, materialId),
        ),
      );
    },
  };

  const getFile: Route = {
    contract: courseWeeklyPlanMaterialGet,
    async handle(request, response, params) {
      if (crossSite(request)) return sendProblem(response, 403, "forbidden");
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const courseId = idOf(params?.courseId);
      const materialId = idOf(params?.materialId);
      if (courseId === null || materialId === null) return sendProblem(response, 404, "not_found");
      await guarded(response, courseWeeklyPlanMaterialGet.id, async () => {
        const result = await port.readMaterialFile(token, courseId, materialId);
        if (result.status !== "read") {
          return result.status === "unauthorized"
            ? sendProblem(response, 401, "unauthorized")
            : sendProblem(response, 404, "not_found");
        }
        const { file } = result;
        const bytes = await storage.read(file.storageRef);
        if (bytes.length !== file.byteSize || sha256(bytes) !== file.sha256) {
          throw new Error("material bytes do not match their record");
        }
        response.writeHead(200, {
          "content-type": file.mediaType,
          "content-length": String(bytes.length),
          "content-disposition": attachmentDisposition(file.fileName),
          "cache-control": "private, no-store",
          "x-content-type-options": "nosniff",
        });
        response.end(bytes);
      });
    },
  };

  return [
    readRoute(teacherCourseWeeklyPlanGet, port.readAsTeacher),
    putWeek,
    postMaterial,
    deleteMaterial,
    readRoute(studentCourseWeeklyPlanGet, port.readAsStudent),
    getFile,
  ];
}

/** The routes over main's application withActor and the attachment file store. */
export function createCourseWeeklyPlanRoutesFor(
  main: { withActor: WithActor },
  env: NodeJS.ProcessEnv,
  root: string,
): Route[] {
  return createCourseWeeklyPlanRoutes(
    createCourseWeeklyPlanPort(main.withActor),
    attachmentStorage(env, root),
  );
}
