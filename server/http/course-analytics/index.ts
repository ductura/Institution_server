import { resolve } from "node:path";

import { Value } from "@sinclair/typebox/value";
import type { ServerResponse } from "node:http";

import { ROUTES } from "../../contracts/index.ts";
import {
  createCourseAnalytics,
  type CourseAnalytic,
  type CourseAnalytics,
  type WithActor,
} from "../../database/index.ts";
import { readAutotyperSettingFile, type AutotyperSetting } from "../../review-flags/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";
import { createSlugReader, type SlugReader } from "../autotyper-flag/index.ts";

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

// EF-217, the switches of a course's analytics over HTTP:
//   GET, PUT /api/v1/teacher/courses/{courseId}/analytics
//   GET /api/v1/student/assignments/{assignmentId}/analytics
// The session decides who asks; app.course_analytics_* and
// app.student_assignment_analytics decide whether the caller teaches the
// course or is a student of the assignment. Every other caller, an unknown and
// a malformed id read the same 404 (C-23). The institution's own setting of the
// autotyper flag is a file, not a row, so it is added here: a list that says
// "shown" for what the institution has off would be untrue.
const contract = (id: string) => {
  const found = ROUTES.find((route) => route.id === id);
  const body = found?.responses.find((response) => response.status === 200)?.body;
  if (found === undefined || body === undefined) throw new Error(`no contract ${id}`);
  return { route: found, body };
};
const READ = contract("teacher.course-analytics.get");
const SWITCH = contract("teacher.course-analytics.put");
const STUDENT = contract("student.assignment-analytics.get");

const BODY_TIMEOUT_MS = 5_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export type CourseAnalyticsRouteOptions = {
  readonly analytics: CourseAnalytics;
  readonly readSlug: SlugReader;
  /** The institution's setting of the autotyper flag by its slug; off unless its file says on. */
  readonly setting: (slug: string | null) => AutotyperSetting;
};

type Outcome =
  | {
      readonly status: "ok";
      readonly analytics: readonly { readonly kind: string; readonly shown: boolean }[];
    }
  | { readonly status: "unauthenticated" | "not_found" | "invalid" | "conflict" | "unavailable" };

export function createCourseAnalyticsRoutes(options: CourseAnalyticsRouteOptions): Route[] {
  async function answer(
    response: ServerResponse,
    { route, body }: ReturnType<typeof contract>,
    token: string,
    result: Outcome,
  ): Promise<void> {
    const unavailable = (reason: string) => {
      reportServerError("route", new Error(reason), requestIdOf(response), route.id);
      sendProblem(response, 503, "unavailable");
    };
    if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
    if (result.status === "not_found") return sendProblem(response, 404, "not_found");
    if (route.id === SWITCH.route.id) {
      if (result.status === "conflict") return sendProblem(response, 409, "conflict");
      if (result.status === "invalid") return sendProblem(response, 422, "invalid_input");
    }
    if (result.status !== "ok") return unavailable(result.status);
    const slug = await options.readSlug(token);
    if (slug === "unavailable") return unavailable("slug");
    const autotyper = options.setting(slug).enabled;
    const value = {
      analytics: result.analytics.map((entry) =>
        entry.kind === "autotyper_flag" ? { ...entry, shown: entry.shown && autotyper } : entry,
      ),
    };
    if (!Value.Check(body, value)) return unavailable("answer outside the contract");
    sendJson(response, 200, value);
  }

  const reading = (
    target: ReturnType<typeof contract>,
    param: "courseId" | "assignmentId",
    read: (token: string, id: string) => Promise<Outcome>,
  ): Route => ({
    contract: target.route,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const id = params?.[param] ?? "";
      if (!UUID.test(id)) return sendProblem(response, 404, "not_found");
      await answer(response, target, token, await read(token, id));
    },
  });

  return [
    reading(READ, "courseId", options.analytics.read),
    {
      contract: SWITCH.route,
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
        const { maxBodyBytes, body } = SWITCH.route.request;
        const raw = await readBodyWithLimit(request, maxBodyBytes!, BODY_TIMEOUT_MS);
        if (!raw.ok) return refuse(response, raw.status, raw.reason);
        const json = parseJson(raw.bytes);
        if (!json.ok) return sendProblem(response, 400, "invalid_json");
        if (!Value.Check(body!, json.value)) return sendProblem(response, 422, "invalid_input");
        const courseId = params?.courseId ?? "";
        if (!UUID.test(courseId)) return sendProblem(response, 404, "not_found");
        const { kind, enabled } = json.value as { kind: CourseAnalytic; enabled: boolean };
        const result = await options.analytics.setEnabled(token, courseId, kind, enabled);
        await answer(response, SWITCH, token, result);
      },
    },
    reading(STUDENT, "assignmentId", options.analytics.readForStudent),
  ];
}

export function createCourseAnalyticsRoutesFor(
  { withActor }: { withActor: WithActor },
  root: string = resolve("config/faculties"),
): Route[] {
  return createCourseAnalyticsRoutes({
    analytics: createCourseAnalytics(withActor),
    readSlug: createSlugReader(withActor),
    setting: (slug) => readAutotyperSettingFile(root, slug),
  });
}
