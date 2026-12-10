// GET /api/v1/teacher/assignments/{assignmentId}/status-export and
// GET /api/v1/teacher/courses/{courseId}/status-export (NF-N-IZVOZ-SRV,
// teacher.assignment-status-export.get and teacher.course-status-export.get):
// the HTTP edge of the teacher's export of submission states. A read that is
// not same-origin is 403 before anything else; then a live session cookie
// (401), the closed query (format csv or xlsx, nothing else: 422), and the
// database decides the rest in one call that also writes the trail row:
// 403 for an existing assignment or course without the relation of a
// teacher of the course, 404 for an unknown, malformed or another
// institution's id and for a practice assignment. The file is written here
// from the checked rows only (status-export-file.ts); a throw is a 503 and is
// reported, without an id or a name.
import type { ServerResponse } from "node:http";

import { ROUTES, workIdFromPath } from "../../contracts/index.ts";
import {
  createAssignmentStatusExportReader,
  createCourseStatusExportReader,
  type StatusExportFormat,
  type StatusExportReader,
} from "../../database/index.ts";
import { messagesHr } from "../../../locales/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import {
  reportServerError,
  requestIdOf,
  sendProblem,
  type Databases,
  type Route,
} from "../index.ts";
import {
  CSV_CONTENT_TYPE,
  statusCsv,
  statusTable,
  statusXlsx,
  XLSX_CONTENT_TYPE,
  type StatusExportLabels,
} from "./status-export-file.ts";

type Scope = {
  readonly id: "teacher.assignment-status-export.get" | "teacher.course-status-export.get";
  readonly param: "assignmentId" | "courseId";
  readonly course: boolean;
  readonly file: string;
};

const ASSIGNMENT: Scope = {
  id: "teacher.assignment-status-export.get",
  param: "assignmentId",
  course: false,
  file: "stanje-predaja",
};
const COURSE: Scope = {
  id: "teacher.course-status-export.get",
  param: "courseId",
  course: true,
  file: "stanje-predaja-kolegij",
};

/** The closed query: exactly one format, csv or xlsx, and no other parameter. */
export function exportFormatOf(url: string | undefined): StatusExportFormat | "invalid" {
  const query = new URLSearchParams((url ?? "").split("?").slice(1).join("?"));
  if ([...query.keys()].some((key) => key !== "format")) return "invalid";
  const formats = query.getAll("format");
  if (formats.length !== 1) return "invalid";
  const format = formats[0];
  return format === "csv" || format === "xlsx" ? format : "invalid";
}

function sendFile(
  response: ServerResponse,
  format: StatusExportFormat,
  name: string,
  bytes: Uint8Array,
): void {
  response.writeHead(200, {
    "content-type": format === "csv" ? CSV_CONTENT_TYPE : XLSX_CONTENT_TYPE,
    "content-length": String(bytes.byteLength),
    "content-disposition": `attachment; filename="${name}.${format}"`,
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(Buffer.from(bytes));
}

function createStatusExportRoute(
  scope: Scope,
  read: StatusExportReader,
  labels: StatusExportLabels,
): Route {
  const contract = ROUTES.find((entry) => entry.id === scope.id);
  if (contract === undefined) throw new Error(`Missing ${scope.id} contract`);
  return {
    contract,
    async handle(request, response, params) {
      const site = request.headersDistinct["sec-fetch-site"];
      if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
        return sendProblem(response, 403, "forbidden");
      }
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const format = exportFormatOf(request.url);
      if (format === "invalid") return sendProblem(response, 422, "invalid_input");
      const id = workIdFromPath(params?.[scope.param] ?? "") ?? "";
      try {
        const result = await read(token, id, format);
        switch (result.status) {
          case "unauthenticated":
            return sendProblem(response, 401, "unauthorized");
          case "forbidden":
            return sendProblem(response, 403, "forbidden");
          case "not_found":
            return sendProblem(response, 404, "not_found");
          case "invalid_input":
            return sendProblem(response, 422, "invalid_input");
          case "unavailable":
            return sendProblem(response, 503, "unavailable");
          case "ok": {
            const table = statusTable(result.rows, labels, scope.course);
            const bytes = format === "csv" ? statusCsv(table) : statusXlsx(table, labels.sheet);
            return sendFile(response, format, scope.file, bytes);
          }
        }
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), scope.id);
        return sendProblem(response, 503, "unavailable");
      }
    },
  };
}

export function createAssignmentStatusExportRoute(
  read: StatusExportReader,
  labels: StatusExportLabels = messagesHr.statusExport,
): Route {
  return createStatusExportRoute(ASSIGNMENT, read, labels);
}

export function createCourseStatusExportRoute(
  read: StatusExportReader,
  labels: StatusExportLabels = messagesHr.statusExport,
): Route {
  return createStatusExportRoute(COURSE, read, labels);
}

/** Both routes over main's application withActor. */
export function createStatusExportRoutesFor(main: Pick<Databases["main"], "withActor">): Route[] {
  return [
    createAssignmentStatusExportRoute(createAssignmentStatusExportReader(main.withActor)),
    createCourseStatusExportRoute(createCourseStatusExportReader(main.withActor)),
  ];
}
