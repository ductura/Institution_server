// The published results of a questionnaire (STE-UPI-1-SRV; docs/contracts/questionnaire-results-v1.md):
//
//   POST /api/v1/teacher/questionnaires/{id}/results   a teacher of the course publishes them
//   DELETE  the same path                              and takes the publication back
//   GET  the same path                                 for them: the day of the publication, or null
//   GET  /api/v1/student/questionnaire-results         those the student may read
//   GET  /api/v1/student/questionnaires/{id}/results   one of them, only as totals
//
// The session decides who asks, the database whether the relation holds and what may be shown
// (the questionnaire store, migration 20261228110000); another's, an unknown, a malformed and a
// not published questionnaire read the same 404 (C-23). The origin of the POST and the DELETE is
// checked by the pipeline and they take no body. Every answer is checked against its contract before it leaves,
// so nothing next to the totals gets out; one outside it is 503 and reported.
import type { IncomingMessage } from "node:http";

import { Value } from "@sinclair/typebox/value";

import { type RouteContract, ROUTES } from "../contracts/index.ts";
import { createQuestionnaireStore, type WithActor } from "../database/index.ts";
import { liveSessionTokenFromCookie } from "../session/index.ts";

import { reportServerError } from "./error-catalog.ts";
import { readBodyWithLimit } from "./mutation-request.ts";
import { sendProblem } from "./problem.ts";
import { requestIdOf } from "./request-id.ts";
import { type Route, sendJson } from "./router.ts";
import { refuse } from "./security-headers.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const BODY_TIMEOUT_MS = 5_000;

export type QuestionnaireResultsPort = Pick<
  ReturnType<typeof createQuestionnaireStore>,
  | "publishResults"
  | "withdrawResults"
  | "resultsDay"
  | "resultsForStudent"
  | "readResultsForStudent"
>;

/** The refusals the database functions give, by code; anything else is a failure (503). */
const REFUSALS = new Map<unknown, readonly [number, string]>([
  ["ZD401", [401, "unauthorized"]],
  ["ZD404", [404, "not_found"]],
  ["ZD409", [409, "conflict"]],
]);

/** A GET is same-origin or carries no Sec-Fetch-Site. */
function sameOrigin(request: IncomingMessage): boolean {
  const site = request.headersDistinct["sec-fetch-site"];
  return site === undefined || (site.length === 1 && site[0] === "same-origin");
}

function contractOf(id: string): RouteContract {
  const contract = ROUTES.find((candidate) => candidate.id === id);
  if (!contract) throw new Error(`the contract has no ${id}`);
  return contract;
}

function route(
  contract: RouteContract,
  answer: (token: string, id: string) => Promise<unknown>,
): Route {
  return {
    contract,
    async handle(request, response, params) {
      if (contract.method === "GET" && !sameOrigin(request)) {
        return sendProblem(response, 403, "forbidden");
      }
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const id = params?.id ?? "";
      if (contract.path.includes("{id}") && !UUID.test(id)) {
        return sendProblem(response, 404, "not_found");
      }
      try {
        if (contract.method !== "GET") {
          const raw = await readBodyWithLimit(request, 0, BODY_TIMEOUT_MS);
          if (!raw.ok) return refuse(response, raw.status, raw.reason);
        }
        const body = await answer(token, id.toLowerCase());
        const schema = contract.responses[0]?.body;
        if (schema === undefined || !Value.Check(schema, body)) {
          throw new Error("answer outside the contract");
        }
        response.setHeader("cache-control", "no-store");
        return sendJson(response, 200, body);
      } catch (error) {
        const refusal = REFUSALS.get((error as { code?: unknown } | null)?.code);
        if (refusal !== undefined) return sendProblem(response, ...refusal);
        reportServerError("route", error, requestIdOf(response), contract.id);
        return sendProblem(response, 503, "unavailable");
      }
    },
  };
}

export function createQuestionnaireResultsRoutes(port: QuestionnaireResultsPort): Route[] {
  return [
    route(contractOf("teacher.questionnaire-results.post"), async (token, id) => ({
      id,
      publishedOn: await port.publishResults(token, id),
    })),
    route(contractOf("teacher.questionnaire-results.delete"), async (token, id) => {
      await port.withdrawResults(token, id);
      return { id, publishedOn: null };
    }),
    route(contractOf("teacher.questionnaire-results.get"), async (token, id) => ({
      id,
      publishedOn: await port.resultsDay(token, id),
    })),
    route(contractOf("student.questionnaire-results.list.get"), async (token) => ({
      questionnaires: await port.resultsForStudent(token),
    })),
    route(contractOf("student.questionnaire-results.get"), (token, id) =>
      port.readResultsForStudent(token, id),
    ),
  ];
}

/** The routes over main's application withActor. */
export function createQuestionnaireResultsRoutesFor(main: { withActor: WithActor }): Route[] {
  return createQuestionnaireResultsRoutes(createQuestionnaireStore(main.withActor));
}
