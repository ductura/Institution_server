// GET /api/v1/teacher/assignments/{assignmentId}/students/{studentId}/declaration
// (teacher.declaration.get), SRV-1213. Sec-Fetch-Site, when sent, exactly one
// same-origin (403), then a live session cookie (401). A body the contract
// does not accept is 503, so a payload the database bound under another
// schema never reaches the teacher half-read.
import { Value } from "@sinclair/typebox/value";

import { ROUTES, workIdFromPath } from "../../contracts/index.ts";
import {
  createTeacherDeclarationReader,
  type TeacherDeclarationReader,
  type WithActor,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import { sendJson, sendProblem, type Route } from "../index.ts";
import { withoutRecorded } from "../statement/index.ts";

export { createTeacherDeclarationConversationRouteFor } from "./conversation.ts";

const ID = "teacher.declaration.get";
// F4-PRE-R06-SRV: the same read checked against the declaration-v2 body.
const ID_V2 = "teacher.declaration-second.get";
// AI-RECORDED-5000: the same read with up to 5000 recorded transfers. A v2 read
// of a declaration that records more than 500 is the documented 503 below.
const ID_V3 = "teacher.declaration-third.get";
// ARH-S8c: the same read checked against the body that also has a withheld state.
const ID_V4 = "teacher.declaration-fourth.get";

export function createTeacherDeclarationRoute(
  read: TeacherDeclarationReader,
  id: typeof ID | typeof ID_V2 | typeof ID_V3 | typeof ID_V4 = ID,
): Route {
  const contract = ROUTES.find((entry) => entry.id === id);
  const body = contract?.responses.find((response) => response.status === 200)?.body;
  if (contract === undefined || body === undefined) throw new Error(`no contract ${id}`);
  return {
    contract,
    async handle(request, response, params) {
      const site = request.headersDistinct["sec-fetch-site"];
      if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
        return sendProblem(response, 403, "forbidden");
      }
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const assignmentId = workIdFromPath(params?.assignmentId ?? "") ?? "";
      const studentId = workIdFromPath(params?.studentId ?? "") ?? "";
      const result = await read(token, assignmentId, studentId);
      switch (result.status) {
        case "ok": {
          // Only v4 has a form without a name; for the others `none` would be a false answer.
          if (result.withheld && id !== ID_V4) {
            return sendProblem(response, 503, "unavailable");
          }
          // SRV-1809: v1 shows ai.recorded empty; v2 and v3 show the list.
          const answer = id === ID ? withoutRecorded<unknown>(result.body) : result.body;
          if (Value.Check(body, answer)) return sendJson(response, 200, answer);
          return sendProblem(response, 503, "unavailable");
        }
        case "unauthenticated":
          return sendProblem(response, 401, "unauthorized");
        case "not_found":
          return sendProblem(response, 404, "not_found");
        case "unavailable":
          return sendProblem(response, 503, "unavailable");
      }
    },
  };
}

export function createTeacherDeclarationRouteFor(main: { withActor: WithActor }): Route {
  return createTeacherDeclarationRoute(createTeacherDeclarationReader(main.withActor));
}

export function createTeacherDeclarationV2RouteFor(main: { withActor: WithActor }): Route {
  return createTeacherDeclarationRoute(createTeacherDeclarationReader(main.withActor), ID_V2);
}

export function createTeacherDeclarationV3RouteFor(main: { withActor: WithActor }): Route {
  // SRV-IZJAVA-AI-UNBOUND: only v3 carries ai.unbound; v1 and v2 stay as they are.
  return createTeacherDeclarationRoute(
    createTeacherDeclarationReader(main.withActor, { unbound: true }),
    ID_V3,
  );
}

export function createTeacherDeclarationV4RouteFor(main: { withActor: WithActor }): Route {
  return createTeacherDeclarationRoute(
    createTeacherDeclarationReader(main.withActor, { unbound: true }),
    ID_V4,
  );
}
