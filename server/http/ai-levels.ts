import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";

import { ROUTES } from "../contracts/index.ts";
import {
  createAiLevels,
  type AiLevelInput,
  type AiLevelNames,
  type AiLevelWriteOutcome,
  type WithActor,
} from "../database/index.ts";
import { liveSessionTokenFromCookie, recordActivity } from "../session/index.ts";

import { reportServerError } from "./error-catalog.ts";
import { readBodyWithLimit } from "./mutation-request.ts";
import { sendProblem } from "./problem.ts";
import { requestIdOf } from "./request-id.ts";
import { parseJson } from "./request-json.ts";
import { sendJson, type Route } from "./router.ts";
import { refuse } from "./security-headers.ts";

// AI-RAZINE-FAKULTET-RUTE-SRV (docs/contracts/ai-levels-v1.md): the faculty's
// AI levels. GET /api/v1/institution/ai-levels for a teacher or an
// administrator; POST it, PUT /{key} and POST /{key}/retire for an
// administrator of the institution. The session decides who asks, the database
// who may. A body or key the closed contract refuses is 422. An answer outside
// the contract or a throw is 503 and reported. Every write goes into the
// levels' trail (in the database) and the institution's action record
// (ADMIN_TRAIL_ACTIONS, change_institution_settings).
const BODY_TIMEOUT_MS = 5_000;

// The texts of a body are also judged here: PostgreSQL cannot store NUL and the
// driver would turn a lone surrogate into U+FFFD, so both are the same 422 as
// every other invisible character, which the database refuses (ZD422). The
// pattern is that of the course announcements; the contract schema is not
// changed (a changed schema would break clients).
const CODE_POINT = "[\\uD800-\\uDBFF][\\uDC00-\\uDFFF]";
const END = "(?![\\s\\S])";
const Text = Type.String({ pattern: `^(?:${CODE_POINT}|[^\\u0000\\uD800-\\uDFFF])+${END}` });
const TEXTS = Type.Object({
  nameHr: Text,
  nameEn: Text,
  descriptionHr: Text,
  descriptionEn: Text,
});

type Response = Parameters<typeof sendProblem>[0];
type Request = Parameters<Route["handle"]>[0];

function contractOf(id: string) {
  const contract = ROUTES.find((route) => route.id === id);
  const body = contract?.responses.find((response) => response.status === 200)?.body;
  if (contract === undefined || body === undefined) throw new Error(`no contract ${id}`);
  return { contract, body };
}

export type AiLevelRoutesOptions = {
  readonly withActor: WithActor;
  /** Session activity for an accepted write (session/recordActivity). */
  readonly recordActivity?: (token: string) => Promise<unknown>;
};

export function createAiLevelRoutes({
  withActor,
  recordActivity: touch,
}: AiLevelRoutesOptions): Route[] {
  const levels = createAiLevels(withActor);
  const get = contractOf("institution.ai-levels.get");
  const post = contractOf("institution.ai-levels.post");
  const put = contractOf("institution.ai-level.put");
  const retire = contractOf("institution.ai-level-retire.post");
  const keyParam = put.contract.request.params;
  if (keyParam === undefined) throw new Error("no key parameter of the AI levels");

  function unavailable(response: Response, id: string, error: unknown) {
    reportServerError("route", error, requestIdOf(response), id);
    sendProblem(response, 503, "unavailable");
  }

  /** The JSON body the contract accepts, or undefined once the refusal is sent. */
  async function bodyOf(
    request: Request,
    response: Response,
    contract: (typeof post)["contract"],
  ): Promise<unknown> {
    const types = request.headersDistinct["content-type"];
    if (
      types?.length !== 1 ||
      types[0]?.split(";")[0]?.trim().toLowerCase() !== "application/json"
    ) {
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
    if (!Value.Check(contract.request.body!, json.value) || !Value.Check(TEXTS, json.value)) {
      sendProblem(response, 422, "invalid_input");
      return undefined;
    }
    return json.value;
  }

  /** The answer to a write: 200 {field: done} or the refusal the outcome names. */
  function answer(
    response: Response,
    token: string,
    route: typeof post,
    field: "created" | "changed",
    result: AiLevelWriteOutcome,
  ) {
    if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
    if (result.status === "forbidden") return sendProblem(response, 403, "forbidden");
    if (result.status === "invalid") return sendProblem(response, 422, "invalid_input");
    const declared = (status: number) => route.contract.errors.some((e) => e.status === status);
    if (result.status === "not_found" && declared(404))
      return sendProblem(response, 404, "not_found");
    if (result.status === "conflict" && declared(409))
      return sendProblem(response, 409, "conflict");
    if (result.status !== "ok")
      return unavailable(response, route.contract.id, new Error(result.status));
    const body = { [field]: result.done };
    if (!Value.Check(route.body, body)) {
      return unavailable(response, route.contract.id, new Error("answer outside the contract"));
    }
    if (touch !== undefined) void touch(token).catch(() => undefined);
    sendJson(response, 200, body);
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
      const result = await levels.read(token);
      if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
      if (result.status === "forbidden") return sendProblem(response, 403, "forbidden");
      if (result.status !== "ok")
        return unavailable(response, get.contract.id, new Error(result.status));
      const body = { levels: result.levels };
      if (!Value.Check(get.body, body)) {
        return unavailable(response, get.contract.id, new Error("answer outside the contract"));
      }
      sendJson(response, 200, body);
    },
  };

  const create: Route = {
    contract: post.contract,
    async handle(request, response) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      const input = await bodyOf(request, response, post.contract);
      if (input === undefined) return;
      answer(response, token, post, "created", await levels.create(token, input as AiLevelInput));
    },
  };

  const rename: Route = {
    contract: put.contract,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      const key = params?.key ?? "";
      if (!Value.Check(keyParam, { key })) return sendProblem(response, 422, "invalid_input");
      const input = await bodyOf(request, response, put.contract);
      if (input === undefined) return;
      answer(
        response,
        token,
        put,
        "changed",
        await levels.rename(token, key, input as AiLevelNames),
      );
    },
  };

  const retireRoute: Route = {
    contract: retire.contract,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      const key = params?.key ?? "";
      if (!Value.Check(keyParam, { key })) return sendProblem(response, 422, "invalid_input");
      // The contract has no body here: anything sent is refused unread.
      const empty = await readBodyWithLimit(request, 0, BODY_TIMEOUT_MS);
      if (!empty.ok) return refuse(response, empty.status, empty.reason);
      answer(response, token, retire, "changed", await levels.retire(token, key));
    },
  };

  return [read, create, rename, retireRoute];
}

/** The routes over main's application withActor; server/server.ts mounts them. */
export function createAiLevelRoutesFor(main: { withActor: WithActor }): Route[] {
  return createAiLevelRoutes({
    withActor: main.withActor,
    recordActivity: (token) => recordActivity(token, main.withActor),
  });
}
