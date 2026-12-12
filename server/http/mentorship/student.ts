import { Value } from "@sinclair/typebox/value";

import { ROUTES } from "../../contracts/index.ts";
import {
  createStudentMentorshipReader,
  MENTORSHIP_NOT_ELIGIBLE,
  type WithActor,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import {
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  sendProblemWith,
  type Route,
} from "../index.ts";

// SRV-1414: the two reads of the student's side of mentorship. The database
// decides who may: a caller with a confirmed teacher role is 403. A request
// from another site is 403 as on the teacher's list.
const find = (id: string) => ROUTES.find((route) => route.id === id)!;
const REQUESTS = find("mentorship.student-requests.get");
const CANDIDATES = find("mentorship.student-mentor-candidates.get");
// SRV-MENTOR-PRAVO: a student who may not ask for a mentor reads the 403 of
// the candidates with the reason; a teacher reads it without one, as before.
const NOT_ELIGIBLE = CANDIDATES.errors.find((e) => e.status === 403 && e.code === "forbidden")!;
const REFUSALS = new Map<string, readonly [number, string]>([
  ["ZD401", [401, "unauthorized"]],
  ["ZD403", [403, "forbidden"]],
]);

export function createMentorshipStudentRoutesFor({ withActor }: { withActor: WithActor }): Route[] {
  const reader = createStudentMentorshipReader(withActor);
  const read = async (contract: typeof REQUESTS, token: string) =>
    contract === REQUESTS
      ? { requests: await reader.requests(token) }
      : { candidates: await reader.candidates(token) };

  return [REQUESTS, CANDIDATES].map((contract) => {
    const success = contract.responses[0]!;
    return {
      contract,
      async handle(request, response) {
        const site = request.headersDistinct["sec-fetch-site"];
        if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
          return sendProblem(response, 403, "forbidden");
        }
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        try {
          const body = await read(contract, token);
          if (!Value.Check(success.body!, body)) throw new Error("invalid mentorship read");
          sendJson(response, 200, body);
        } catch (error) {
          const code =
            error && typeof error === "object" && "code" in error ? error.code : undefined;
          if (code === MENTORSHIP_NOT_ELIGIBLE) {
            return sendProblemWith(response, NOT_ELIGIBLE, { reason: MENTORSHIP_NOT_ELIGIBLE });
          }
          const refusal = typeof code === "string" ? REFUSALS.get(code) : undefined;
          if (refusal !== undefined) return sendProblem(response, ...refusal);
          reportServerError("route", error, requestIdOf(response), contract.id);
          sendProblem(response, 503, "unavailable");
        }
      },
    };
  });
}
