import { Value } from "@sinclair/typebox/value";

import { InstitutionMentorWorkload, institutionMentorWorkloadGet } from "../../contracts/index.ts";
import {
  createMentorWorkloadReader,
  type MentorWorkloadResult,
  type WithActor,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import { reportServerError, requestIdOf, sendJson, sendProblem, type Route } from "../index.ts";

type MentorWorkload = Extract<MentorWorkloadResult, { status: "ok" }>["workload"];

/** The workload as the contract's body, or undefined when it falls outside it. */
export function mentorWorkloadBodyOf(
  workload: MentorWorkload,
): InstitutionMentorWorkload | undefined {
  const body = {
    asOf: workload.asOf.toISOString(),
    mentors: workload.mentors.map(({ mentorId, name, mentees, awaitingReview }) => ({
      mentorId,
      name: name === null ? null : { givenName: name.givenName, familyName: name.familyName },
      mentees,
      awaitingReview,
    })),
  };
  return Value.Check(InstitutionMentorWorkload, body) ? body : undefined;
}

export type MentorWorkloadReader = (token: string) => Promise<MentorWorkloadResult>;

/**
 * GET /api/v1/institution/mentor-workload (SRV-MENTOR-OPTEREC): the workload
 * of the mentors of the caller's institution for its confirmed administrator.
 * The database decides who reads (ZD401, ZD403) and counts; the handler adds
 * the same-origin read, no query and the contract check of the answer
 * (anything outside it is 503).
 */
export function createMentorWorkloadRoute(read: MentorWorkloadReader): Route {
  return {
    contract: institutionMentorWorkloadGet,
    async handle(request, response) {
      const site = request.headersDistinct["sec-fetch-site"];
      if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
        return sendProblem(response, 403, "forbidden");
      }
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const target = request.url ?? "";
      const queryAt = target.indexOf("?");
      if (queryAt >= 0 && new URLSearchParams(target.slice(queryAt + 1)).size > 0) {
        return sendProblem(response, 422, "invalid_input");
      }
      try {
        const result = await read(token);
        if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (result.status === "forbidden") return sendProblem(response, 403, "forbidden");
        const body = mentorWorkloadBodyOf(result.workload);
        if (body !== undefined) return sendJson(response, 200, body);
        reportServerError(
          "route",
          new Error("answer outside the contract"),
          requestIdOf(response),
          institutionMentorWorkloadGet.id,
        );
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), institutionMentorWorkloadGet.id);
      }
      sendProblem(response, 503, "unavailable");
    },
  };
}

/** The route over main's application withActor; server/server.ts mounts it. */
export function createMentorWorkloadRouteFor({ withActor }: { withActor: WithActor }): Route {
  return createMentorWorkloadRoute(createMentorWorkloadReader(withActor));
}
