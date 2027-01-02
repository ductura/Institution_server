// OC-225, OC-226 and OC-309: the HTTP edge of the rubric of an assignment in other languages and
// in plain language (contracts in routes/rubric-variants.ts). A teacher of the assignment says the
// language of the rubric, writes a variant and confirms it; a student reads confirmed ones only.
// Who may, and whether a text is the same rubric in other words, is the database's. Everyone
// without a part in the assignment, an unknown and a malformed id are the same 404 (C-23); an
// answer outside the contract or a throw is 503 and is reported.
import { Value } from "@sinclair/typebox/value";

import { rubricVariantRoutes } from "../../contracts/index.ts";
import {
  createRubricVariants,
  type RubricVariantsStore,
  type RubricVariantText,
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
  type Route,
  sendJson,
  sendProblem,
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

type RouteId = (typeof rubricVariantRoutes)[number]["id"];
type Ask = (token: string, assignmentId: string, body: unknown) => Promise<unknown>;

/** The body was checked against the contract of its route before the ask. */
const asksOf = (store: RubricVariantsStore): Record<RouteId, Ask> => ({
  "teacher.assignment-rubric-variants.get": (token, id) => store.forTeacher(token, id),
  "student.assignment-rubric-variants.get": (token, id) => store.forStudent(token, id),
  "teacher.assignment-rubric-language.put": (token, id, body) =>
    store.setLanguage(token, id, (body as { language: string }).language),
  "teacher.assignment-rubric-variant.put": (token, id, body) =>
    store.save(token, id, body as RubricVariantText),
  "teacher.assignment-rubric-variant-confirmation.post": (token, id, body) =>
    store.confirm(token, id, body as Parameters<RubricVariantsStore["confirm"]>[2]),
});

export function createRubricVariantRoutesFor(
  main: { withActor: WithActor },
  recordTeaching: TeachingRecord = NO_TEACHING_RECORD,
): Route[] {
  const asks = asksOf(createRubricVariants(main.withActor));
  return rubricVariantRoutes.map((contract): Route => {
    const writes = contract.method !== "GET";
    return {
      contract,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const assignmentId = params?.assignmentId ?? "";
        if (!UUID.test(assignmentId)) return refuse(response, 404, "not_found");
        let sent: unknown;
        if ("body" in contract.request) {
          const types = request.headersDistinct["content-type"];
          if (
            types?.length !== 1 ||
            types[0]?.split(";")[0]?.trim().toLowerCase() !== "application/json"
          ) {
            return refuse(response, 415, "unsupported_media_type");
          }
          const raw = await readBodyWithLimit(
            request,
            contract.request.maxBodyBytes,
            BODY_TIMEOUT_MS,
          );
          if (!raw.ok) return refuse(response, raw.status, raw.reason);
          const json = parseJson(raw.bytes);
          if (!json.ok) return sendProblem(response, 400, "invalid_json");
          // PostgreSQL's jsonb refuses U+0000 before the database could judge the text.
          if (
            !Value.Check(contract.request.body, json.value) ||
            JSON.stringify(json.value).includes("\\u0000")
          ) {
            return sendProblem(response, 422, "invalid_input");
          }
          sent = json.value;
        }
        try {
          const body = await asks[contract.id](token, assignmentId, sent);
          if (!Value.Check(contract.responses[0].body, body)) {
            throw new Error("answer outside the contract");
          }
          sendJson(response, 200, body);
          if (writes) {
            void recordActivity(token, main.withActor).catch(() => undefined);
            recordTeaching(token, response, "assignment_changed", "assignment", assignmentId);
          }
        } catch (error) {
          const code =
            error && typeof error === "object" && "code" in error ? error.code : undefined;
          const refusal = ERRORS.get(code);
          if (refusal !== undefined) return sendProblem(response, ...refusal);
          reportServerError("route", error, requestIdOf(response), contract.id);
          sendProblem(response, 503, "unavailable");
        }
      },
    };
  });
}
