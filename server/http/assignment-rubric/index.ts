// SRV-V17-RUBRIC-DEF (Ductus#2055, val 17): the HTTP edge of the rubric of an assignment. A
// teacher of the assignment reads it and adds a version; a student of the assignment reads it
// (the six default criteria while none is set). Who may is the database's; the institution, the
// author and the assignment come from the session and the path, never from the body. Everyone
// without a part in the assignment, another institution, an unknown and a malformed id are the
// same 404; input outside the contract is 422, a stale expectedVersion is 409, an answer outside
// the contract or a throw is 503 and the throw is reported.
import { Value } from "@sinclair/typebox/value";

import { AssignmentRubricInput, assignmentRubricRoutes } from "../../contracts/index.ts";
import {
  createAssignmentRubric,
  type RubricCriterion,
  type RubricScaleEntry,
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

const ERRORS = new Map<unknown, readonly [number, string]>([
  ["ZD401", [401, "unauthorized"]],
  ["ZD404", [404, "not_found"]],
  ["ZD409", [409, "conflict"]],
  ["ZD422", [422, "invalid_input"]],
]);

export function createAssignmentRubricRoutesFor(
  main: { withActor: WithActor },
  recordTeaching: TeachingRecord = NO_TEACHING_RECORD,
): Route[] {
  const store = createAssignmentRubric(main.withActor);
  return assignmentRubricRoutes.map((contract): Route => {
    const success = contract.responses[0]!;
    return {
      contract,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const assignmentId = params?.assignmentId ?? "";
        if (!UUID.test(assignmentId)) return sendProblem(response, 404, "not_found");
        try {
          let body: unknown;
          if (contract.id === "teacher.assignment-rubric.get") {
            body = await store.forTeacher(token, assignmentId);
          } else if (contract.id === "student.assignment-rubric.get") {
            body = await store.forStudent(token, assignmentId);
          } else if (contract.id === "teacher.assignment-rubric-scale.get") {
            body = await store.scale(token, assignmentId, "teacher");
          } else if (contract.id === "student.assignment-rubric-scale.get") {
            body = await store.scale(token, assignmentId, "student");
          } else if (contract.id === "teacher.assignment-rubric-stats.get") {
            body = await store.stats(token, assignmentId);
          } else if (contract.id === "teacher.assignment-rubric-changes.get") {
            const rows = await store.changes(token, assignmentId, "teacher");
            body = { changes: rows };
          } else if (contract.id === "student.assignment-rubric-changes.get") {
            const rows = await store.changes(token, assignmentId, "student");
            body = {
              changes: rows.map(({ carriedMarks: _c, droppedMarks: _d, ...row }) => row),
            };
          } else {
            const json = await jsonBody(request, response, contract.request.maxBodyBytes!);
            if (json === undefined) return;
            if (!Value.Check(AssignmentRubricInput, json) || hasNul(json)) {
              return sendProblem(response, 422, "invalid_input");
            }
            const sent = json as {
              expectedVersion: number;
              criteria: RubricCriterion[];
              scale?: RubricScaleEntry[];
            };
            if (sent.scale !== undefined && !isScale(sent.scale, sent.criteria)) {
              return sendProblem(response, 422, "invalid_input");
            }
            body = await store.publish(
              token,
              assignmentId,
              sent.expectedVersion,
              sent.criteria,
              sent.scale,
            );
          }
          if (success.body !== undefined && !Value.Check(success.body, body)) {
            reportServerError(
              "route",
              new Error("answer outside the contract"),
              requestIdOf(response),
              contract.id,
            );
            return sendProblem(response, 503, "unavailable");
          }
          sendJson(response, 200, body);
          // An accepted write counts as activity (session/activity.ts); reads and refusals do not.
          if (contract.method === "PUT") {
            void recordActivity(token, main.withActor).catch(() => undefined);
            // KONZ-NASTAVA-SRV: a new version of the rubric changes the criteria of the assignment.
            recordTeaching(token, response, "criteria_changed", "assignment", assignmentId);
          }
          return;
        } catch (error) {
          const code =
            error && typeof error === "object" && "code" in error ? error.code : undefined;
          const refusal = ERRORS.get(code);
          if (refusal !== undefined) return sendProblem(response, ...refusal);
          reportServerError("route", error, requestIdOf(response), contract.id);
          return sendProblem(response, 503, "unavailable");
        }
      },
    };
  });
}

/** OC-4: the bounds the contract states in words; the database checks the same (is_rubric_scale). */
function isScale(scale: readonly RubricScaleEntry[], criteria: readonly RubricCriterion[]) {
  const ids = new Set(criteria.map((criterion) => criterion.id));
  // delete answers false for an id that is no criterion or was already used.
  return scale.every(
    ({ id, weight, points }) =>
      ids.delete(id) &&
      (weight !== null || points !== null) &&
      (weight === null || (weight >= 1 && weight <= 100)) &&
      (points === null ||
        points.every((n) => n >= 0 && n <= 1000 && Math.round(n * 10) / 10 === n)),
  );
}

/** PostgreSQL's jsonb refuses U+0000 before the database could judge the text: it is input outside the contract. */
function hasNul(value: unknown): boolean {
  if (typeof value === "string") return value.includes("\u0000");
  if (Array.isArray(value)) return value.some(hasNul);
  if (value !== null && typeof value === "object") return Object.values(value).some(hasNul);
  return false;
}

async function jsonBody(
  req: Parameters<Route["handle"]>[0],
  res: Parameters<Route["handle"]>[1],
  limit: number,
): Promise<unknown> {
  const types = req.headersDistinct["content-type"];
  if (types?.length !== 1 || types[0]?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    refuse(res, 415, "unsupported_media_type");
    return undefined;
  }
  const raw = await readBodyWithLimit(req, limit, BODY_TIMEOUT_MS);
  if (!raw.ok) {
    refuse(res, raw.status, raw.reason);
    return undefined;
  }
  const parsed = parseJson(raw.bytes);
  if (!parsed.ok) {
    sendProblem(res, 400, "invalid_json");
    return undefined;
  }
  return parsed.value;
}
