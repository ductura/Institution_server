// GET and POST /api/v1/teacher/assignments/{assignmentId}/team-deadline-grants
// (teacher.team-deadline-grants.get, teacher.team-deadline-grant.post),
// TIM-ROK-IZNIMKA-SRV: the teacher of an assignment lists the deadline grants
// of its work teams and gives one team an extension or a late exception. The
// HTTP edge only; the rules are the database's
// (server/database/deadline-extensions/team-grants.ts, migration
// 20261224060000). The origin layer checks the POST before it gets here. A
// malformed, refused or unknown id is the same 404 (C-23); a body the contract
// does not accept is 422; an answer outside the contract, or a throw, is 503
// and the throw is reported, never a partial answer.
import { Value } from "@sinclair/typebox/value";

import { ROUTES } from "../../contracts/index.ts";
import type { TeamDeadlineGrants } from "../../database/index.ts";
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
  type TeachingRecord,
} from "../index.ts";

const BODY_TIMEOUT_MS = 5_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function contractOf(id: string) {
  const contract = ROUTES.find((route) => route.id === id);
  const body = contract?.responses.find((r) => r.status === 200 || r.status === 201)?.body;
  if (contract === undefined || body === undefined) throw new Error(`no contract ${id}`);
  return { contract, body };
}

function listRoute(port: TeamDeadlineGrants): Route {
  const { contract, body } = contractOf("teacher.team-deadline-grants.get");
  return {
    contract,
    async handle(request, response, params) {
      const site = request.headersDistinct["sec-fetch-site"];
      if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
        return sendProblem(response, 403, "forbidden");
      }
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const assignmentId = params?.assignmentId ?? "";
      if (!UUID.test(assignmentId)) return sendProblem(response, 404, "not_found");
      try {
        const result = await port.listTeamDeadlineGrants(token, assignmentId.toLowerCase());
        if (result.status !== "read") {
          return result.status === "unauthorized"
            ? sendProblem(response, 401, "unauthorized")
            : sendProblem(response, 404, "not_found");
        }
        const answer = { grants: result.grants };
        if (Value.Check(body, answer)) return sendJson(response, 200, answer);
        reportServerError(
          "route",
          new Error("answer outside the contract"),
          requestIdOf(response),
          contract.id,
        );
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };
}

function grantRoute(port: TeamDeadlineGrants, recordTeaching: TeachingRecord): Route {
  const { contract, body } = contractOf("teacher.team-deadline-grant.post");
  const input = contract.request.body!;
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
      if (!Value.Check(input, json.value)) return sendProblem(response, 422, "invalid_input");
      const assignmentId = params?.assignmentId ?? "";
      if (!UUID.test(assignmentId)) return sendProblem(response, 404, "not_found");
      const sent = json.value as { teamId: string; kind: string; at: string; reasonId: string };
      try {
        const result = await port.grantTeamDeadline(token, {
          assignmentId: assignmentId.toLowerCase(),
          teamId: sent.teamId.toLowerCase(),
          kind: sent.kind,
          at: sent.at,
          reasonId: sent.reasonId,
        });
        if (result.status === "invalid_input") return sendProblem(response, 422, "invalid_input");
        if (result.status !== "granted") {
          return result.status === "unauthorized"
            ? sendProblem(response, 401, "unauthorized")
            : sendProblem(response, 404, "not_found");
        }
        const answer = { grant: result.grant };
        if (Value.Check(body, answer)) {
          sendJson(response, 201, answer);
          // KONZ-NASTAVA-SRV: the due date of the assignment moved for one team.
          recordTeaching(
            token,
            response,
            "deadline_changed",
            "assignment",
            assignmentId.toLowerCase(),
          );
          return;
        }
        reportServerError(
          "route",
          new Error("answer outside the contract"),
          requestIdOf(response),
          contract.id,
        );
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };
}

/** The routes over one port: the list of a work team's deadline grants, then the grant. */
export function createTeamDeadlineGrantRoutes(
  port: TeamDeadlineGrants,
  recordTeaching: TeachingRecord,
): Route[] {
  return [listRoute(port), grantRoute(port, recordTeaching)];
}
