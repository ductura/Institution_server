import { ROUTES, workIdFromPath } from "../../contracts/index.ts";
import {
  createTeacherSubmissionReader,
  type TeacherSubmissionReader,
  type WithActor,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import { sendJson, sendProblem, type Route } from "../index.ts";

/** The contract names the version; only the second one can say that the lateness is withheld. */
export function createTeacherSubmissionDetailRoute(
  id: "teacher.submission-detail.get" | "teacher.submission-detail-second.get",
  read: TeacherSubmissionReader,
): Route {
  const contract = ROUTES.find((entry) => entry.id === id);
  if (contract === undefined) throw new Error("Missing teacher submission detail contract");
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
        case "ok":
          if (id === "teacher.submission-detail.get" && result.body.late === null)
            return sendProblem(response, 503, "unavailable");
          return sendJson(response, 200, result.body);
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

export function createTeacherSubmissionDetailRoutesFor(main: { withActor: WithActor }): Route[] {
  const read = createTeacherSubmissionReader(main.withActor);
  return [
    createTeacherSubmissionDetailRoute("teacher.submission-detail.get", read),
    createTeacherSubmissionDetailRoute("teacher.submission-detail-second.get", read),
  ];
}

// NF-N-IZVOZ-SRV: the teacher's export of submission states, CSV or XLSX.
export {
  createAssignmentStatusExportRoute,
  createCourseStatusExportRoute,
  createStatusExportRoutesFor,
  exportFormatOf,
} from "./status-export.ts";
