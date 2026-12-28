// SRV-PRAVILA-FAKULTETA: the HTTP edge of student.work-rules.get and student.work-rules.put,
// the student's choice of rules for the own work (unit, other with a Lekta profile, free). The
// caller comes from the session, the assignment from the path; who may read and write is the
// database's (the student of the work, C-23), so a teacher, a mentor, another student, an
// unknown and a malformed id are the same 404, and no teacher can set or lock the choice. A
// body outside the contract, a mode with a profile it does not take or a profile outside the
// Lekta catalogue is 422; a throw is 503 and is reported.
import type { ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import {
  studentWorkRulesGet,
  studentWorkRulesPut,
  type WorkRulesChoiceInput,
} from "../../contracts/index.ts";
import { createWorkRules, type WithActor } from "../../database/index.ts";
import { liveSessionTokenFromCookie, recordActivity } from "../../session/index.ts";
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

const JSON_MEDIA_TYPE = /^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/iu;
const BODY_TIMEOUT_MS = 5_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

type Refusal = "unauthorized" | "not_found" | "invalid_input";

function sendRefusal(response: ServerResponse, code: Refusal): void {
  if (code === "unauthorized") return sendProblem(response, 401, code);
  if (code === "not_found") return sendProblem(response, 404, code);
  sendProblem(response, 422, code);
}

function unavailable(response: ServerResponse, route: string, error: unknown): void {
  reportServerError("route", error, requestIdOf(response), route);
  sendProblem(response, 503, "unavailable");
}

/** The assignment id of the path in its one spelling (lowercase), or undefined. */
function assignmentIdOf(sent: string | undefined): string | undefined {
  const id = (sent ?? "").toLowerCase();
  return UUID.test(id) ? id : undefined;
}

export function createWorkRulesRoutesFor({ withActor }: { withActor: WithActor }): Route[] {
  const workRules = createWorkRules(withActor);
  return [
    {
      contract: studentWorkRulesGet,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendRefusal(response, "unauthorized");
        const assignmentId = assignmentIdOf(params?.assignmentId);
        if (assignmentId === undefined) return sendRefusal(response, "not_found");
        try {
          const result = await workRules.read(token, assignmentId);
          if (result.status !== "read") return sendRefusal(response, result.status);
          const { choice, inForce, mayChoose, submitted } = result;
          sendJson(response, 200, { ...choice, inForce, mayChoose, submitted });
        } catch (error) {
          unavailable(response, studentWorkRulesGet.id, error);
        }
      },
    },
    {
      contract: studentWorkRulesPut,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const types = request.headersDistinct["content-type"];
        if (types?.length !== 1 || !JSON_MEDIA_TYPE.test(types[0] ?? "")) {
          return refuse(response, 415, "unsupported_media_type");
        }
        const raw = await readBodyWithLimit(
          request,
          studentWorkRulesPut.request.maxBodyBytes ?? 0,
          BODY_TIMEOUT_MS,
        );
        if (!raw.ok) return refuse(response, raw.status, raw.reason);
        const json = parseJson(raw.bytes);
        if (!json.ok) return sendProblem(response, 400, "invalid_json");
        const assignmentId = assignmentIdOf(params?.assignmentId);
        if (assignmentId === undefined) return sendRefusal(response, "not_found");
        if (!Value.Check(studentWorkRulesPut.request.body!, json.value)) {
          return sendRefusal(response, "invalid_input");
        }
        try {
          const result = await workRules.save(
            token,
            assignmentId,
            json.value as WorkRulesChoiceInput,
          );
          if (result.status !== "saved") return sendRefusal(response, result.status);
          sendJson(response, 200, result.choice);
        } catch (error) {
          return unavailable(response, studentWorkRulesPut.id, error);
        }
        void recordActivity(token, withActor).catch(() => undefined);
      },
    },
  ];
}
