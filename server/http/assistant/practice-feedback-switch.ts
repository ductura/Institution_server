// GET and PUT /api/v1/teacher/assignments/{assignmentId}/practice-feedback
// (teacher.practice-feedback.get and .put), FUN-ASISTENT-POVRATNA-SRV2 (Daniel
// 29. 11. 2026., FUN2-P4; Ductus#2063 c.7291278147): a teacher of the
// assignment's course reads and switches the assistant's feedback on the
// practice assignment, off by default. The session decides who asks, the
// database whether the relation holds (app.assignment_practice_feedback_read and
// app.assignment_practice_feedback_switch): anyone else, a mentorship, an
// unknown and a malformed assignment read the same 404 (C-23); an assignment
// that is not a practice one is 422. Every answer is checked against its
// contract; a row the port cannot vouch for is 503.
import { Value } from "@sinclair/typebox/value";

import { ROUTES } from "../../contracts/index.ts";
import {
  createPracticeFeedbackSwitchPort,
  type PracticeFeedbackSwitch,
  type PracticeFeedbackSwitchPort,
  type WithActor,
} from "../../database/index.ts";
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
} from "../index.ts";

// The handler's own types: this folder imports nothing of node:http (S1).
type Request = Parameters<Route["handle"]>[0];
type Response = Parameters<Route["handle"]>[1];

const BODY_TIMEOUT_MS = 5_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function contractOf(id: string) {
  const contract = ROUTES.find((route) => route.id === id);
  const body = contract?.responses.find((r) => r.status === 200)?.body;
  if (contract === undefined || body === undefined) throw new Error(`no contract ${id}`);
  return { contract, body };
}

const idOf = (segment: string | undefined) =>
  segment !== undefined && UUID.test(segment) ? segment.toLowerCase() : null;

/** A GET is same-origin or carries no Sec-Fetch-Site. */
function sameOrigin(request: Request): boolean {
  const site = request.headersDistinct["sec-fetch-site"];
  return site === undefined || (site.length === 1 && site[0] === "same-origin");
}

/** The outcome on the wire: 401, 404, 422, else the checked answer; a throw is 503. */
async function answer(
  response: Response,
  { contract, body }: ReturnType<typeof contractOf>,
  run: () => Promise<PracticeFeedbackSwitch>,
): Promise<void> {
  try {
    const result = await run();
    if (result.status === "unauthorized") return sendProblem(response, 401, "unauthorized");
    if (result.status === "invalid_input") return sendProblem(response, 422, "invalid_input");
    if (result.status !== "read") return sendProblem(response, 404, "not_found");
    const value = { enabled: result.enabled };
    if (Value.Check(body, value)) return sendJson(response, 200, value);
    reportServerError(
      "route",
      new Error("answer outside the contract"),
      requestIdOf(response),
      contract.id,
    );
  } catch (error) {
    reportServerError("route", error, requestIdOf(response), contract.id);
  }
  sendProblem(response, 503, "unavailable");
}

export function createPracticeFeedbackSwitchRoutes(port: PracticeFeedbackSwitchPort): Route[] {
  const READ = contractOf("teacher.practice-feedback.get");
  const SET = contractOf("teacher.practice-feedback.put");
  return [
    {
      contract: READ.contract,
      async handle(request, response, params) {
        if (!sameOrigin(request)) return sendProblem(response, 403, "forbidden");
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const assignmentId = idOf(params?.assignmentId);
        if (assignmentId === null) return sendProblem(response, 404, "not_found");
        await answer(response, READ, () => port.read(token, assignmentId));
      },
    },
    {
      contract: SET.contract,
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
        const raw = await readBodyWithLimit(
          request,
          SET.contract.request.maxBodyBytes!,
          BODY_TIMEOUT_MS,
        );
        if (!raw.ok) return refuse(response, raw.status, raw.reason);
        const json = parseJson(raw.bytes);
        if (!json.ok) return sendProblem(response, 400, "invalid_json");
        if (!Value.Check(SET.contract.request.body!, json.value)) {
          return sendProblem(response, 422, "invalid_input");
        }
        const assignmentId = idOf(params?.assignmentId);
        if (assignmentId === null) return sendProblem(response, 404, "not_found");
        const { enabled } = json.value as { enabled: boolean };
        await answer(response, SET, () => port.set(token, assignmentId, enabled));
      },
    },
  ];
}

/** The two routes over main's application withActor. */
export function createPracticeFeedbackSwitchRoutesFor(main: { withActor: WithActor }): Route[] {
  return createPracticeFeedbackSwitchRoutes(createPracticeFeedbackSwitchPort(main.withActor));
}
