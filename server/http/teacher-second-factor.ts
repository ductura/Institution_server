import { Value } from "@sinclair/typebox/value";

import { ROUTES } from "../contracts/index.ts";
import { createTeacherSecondFactorSetting, type WithActor } from "../database/index.ts";
import { liveSessionTokenFromCookie, recordActivity } from "../session/index.ts";

import { reportServerError } from "./error-catalog.ts";
import { readBodyWithLimit } from "./mutation-request.ts";
import { sendProblem } from "./problem.ts";
import { requestIdOf } from "./request-id.ts";
import { parseJson } from "./request-json.ts";
import { sendJson, type Route } from "./router.ts";
import { refuse } from "./security-headers.ts";

// GET and PUT /api/v1/institution/teacher-two-step (IDE-2FA-SRV-NASTAVNIK):
// whether the institution asks its teachers for two-step sign-in. The session
// decides who asks; the database decides who may: an account that is not a
// confirmed administrator of the institution is 403. A body the closed contract
// refuses is 422. An answer outside the contract or a throw is 503 and
// reported. The change goes into the setting's trail (in the database) and the
// institution's action record (ADMIN_TRAIL_ACTIONS, change_institution_settings).
const BODY_TIMEOUT_MS = 5_000;

function contractOf(id: string) {
  const contract = ROUTES.find((route) => route.id === id);
  const body = contract?.responses.find((response) => response.status === 200)?.body;
  if (contract === undefined || body === undefined) throw new Error(`no contract ${id}`);
  return { contract, body };
}

export type TeacherSecondFactorRoutesOptions = {
  readonly withActor: WithActor;
  /** Session activity for an accepted write (session/recordActivity). */
  readonly recordActivity?: (token: string) => Promise<unknown>;
};

export function createTeacherSecondFactorRoutes({
  withActor,
  recordActivity: touch,
}: TeacherSecondFactorRoutesOptions): Route[] {
  const setting = createTeacherSecondFactorSetting(withActor);
  const get = contractOf("institution.teacher-second-factor.get");
  const put = contractOf("institution.teacher-second-factor.put");
  const input = put.contract.request.body;
  if (input === undefined) throw new Error("no request body of the teacher setting");

  function unavailable(response: Parameters<typeof sendProblem>[0], id: string, error: unknown) {
    reportServerError("route", error, requestIdOf(response), id);
    sendProblem(response, 503, "unavailable");
  }

  const read: Route = {
    contract: get.contract,
    async handle(request, response) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const target = request.url ?? "";
      const queryAt = target.indexOf("?");
      if (queryAt >= 0 && new URLSearchParams(target.slice(queryAt + 1)).size > 0) {
        return sendProblem(response, 422, "invalid_input");
      }
      const result = await setting.read(token);
      if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
      if (result.status === "forbidden") return sendProblem(response, 403, "forbidden");
      if (result.status !== "ok")
        return unavailable(response, get.contract.id, new Error(result.status));
      const body = { required: result.required };
      if (!Value.Check(get.body, body)) {
        return unavailable(response, get.contract.id, new Error("answer outside the contract"));
      }
      sendJson(response, 200, body);
    },
  };

  const replace: Route = {
    contract: put.contract,
    async handle(request, response) {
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
        put.contract.request.maxBodyBytes!,
        BODY_TIMEOUT_MS,
      );
      if (!raw.ok) return refuse(response, raw.status, raw.reason);
      const json = parseJson(raw.bytes);
      if (!json.ok) return sendProblem(response, 400, "invalid_json");
      if (!Value.Check(input, json.value)) return sendProblem(response, 422, "invalid_input");
      const { required } = json.value as { required: boolean };
      const result = await setting.put(token, required);
      if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
      if (result.status === "forbidden") return sendProblem(response, 403, "forbidden");
      if (result.status === "invalid") return sendProblem(response, 422, "invalid_input");
      if (result.status !== "ok")
        return unavailable(response, put.contract.id, new Error(result.status));
      const body = { changed: result.changed };
      if (!Value.Check(put.body, body)) {
        return unavailable(response, put.contract.id, new Error("answer outside the contract"));
      }
      if (touch !== undefined) void touch(token).catch(() => undefined);
      sendJson(response, 200, body);
    },
  };

  return [read, replace];
}

/** The routes over main's application withActor; server/server.ts mounts them. */
export function createTeacherSecondFactorRoutesFor(main: { withActor: WithActor }): Route[] {
  return createTeacherSecondFactorRoutes({
    withActor: main.withActor,
    recordActivity: (token) => recordActivity(token, main.withActor),
  });
}
