// KOL-SRV-PRAVILA (Ductus#2064 c.7464877770; Daniel 6 Dec 2026, "Stranica kolegija"): how a course
// is passed ("Kako se polaže"), read and entered by its teacher.
// GET and PUT /api/v1/teacher/courses/{courseId}/passing-rules (teacher.course-passing-rules.get
// and .put).
//
// The session decides who asks; the database decides the relation (C-23): only the open holder or
// a member of the teaching team of the course. Anyone else of the caller's institution is 403; a
// course outside it, an unknown and a malformed id are 404. A body outside the contract, or a
// number outside the bounds the contract states in words, is 422 before anything is read; the database checks the rules again (shares, thresholds, the grade
// scale, the limits of a text) and its refusal is 422 too. A cross-site GET is 403 before anything
// is read; the PUT passes the router's mutation guard first. Every answer is checked against its
// contract before it leaves; one outside it is 503 and reported.
import type { ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import { ROUTES } from "../../contracts/index.ts";
import {
  type CoursePassingRulesPort,
  type CoursePassingRulesResult,
  createCoursePassingRulesPort,
  type PassingRulesInput,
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

const BODY_TIMEOUT_MS = 5_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function contractOf(id: string) {
  const contract = ROUTES.find((route) => route.id === id);
  const body = contract?.responses.find((response) => response.status === 200)?.body;
  if (contract === undefined || body === undefined) throw new Error(`no contract ${id}`);
  return { contract, body };
}
const READ = contractOf("teacher.course-passing-rules.get");
const WRITE = contractOf("teacher.course-passing-rules.put");

/** A number of numeric(6,2) from 0 to `max`, at most two decimals, or null. */
const amount = (value: number | null, max = 9999.99) =>
  value === null ||
  (value >= 0 && value <= max && Math.abs(value * 100 - Math.round(value * 100)) < 1e-6);
const threshold = (value: number | null, unit: "points" | "percent" | null) =>
  (value === null) === (unit === null) && amount(value, unit === "percent" ? 100 : 9999.99);

/**
 * The bounds of every number of the rules, which the contract states in words: an amount 0 to
 * 9999.99, a share or a percent at most 100, at most two decimals, a threshold with its unit. The
 * database checks them again with the rest of the rules (sums, the scale).
 */
export function numbersWithinBounds(rules: PassingRulesInput): boolean {
  return (
    rules.elements.every(
      (element) =>
        amount(element.points) &&
        amount(element.sharePercent, 100) &&
        threshold(element.threshold, element.thresholdUnit),
    ) &&
    threshold(rules.passThreshold, rules.passThresholdUnit) &&
    rules.gradeScale.every((band) => amount(band.minPoints))
  );
}

const idOf = (segment: string | undefined) =>
  segment !== undefined && UUID.test(segment) ? segment.toLowerCase() : null;

/** The outcome on the wire: 401, 403, 404, 422, else the checked answer. */
function send(
  response: ServerResponse,
  { contract, body }: typeof READ,
  result: CoursePassingRulesResult,
): void {
  switch (result.status) {
    case "unauthorized":
      return sendProblem(response, 401, "unauthorized");
    case "forbidden":
      return sendProblem(response, 403, "forbidden");
    case "not_found":
      return sendProblem(response, 404, "not_found");
    case "invalid_input":
      return sendProblem(response, 422, "invalid_input");
  }
  const answer = { courseId: result.courseId, passingRules: result.passingRules };
  if (Value.Check(body, answer)) return sendJson(response, 200, answer);
  reportServerError(
    "route",
    new Error("answer outside the contract"),
    requestIdOf(response),
    contract.id,
  );
  sendProblem(response, 503, "unavailable");
}

async function guarded(
  response: ServerResponse,
  id: string,
  run: () => Promise<void>,
): Promise<void> {
  try {
    await run();
  } catch (error) {
    reportServerError("route", error, requestIdOf(response), id);
    sendProblem(response, 503, "unavailable");
  }
}

export function createTeacherCoursePassingRulesRoutes(port: CoursePassingRulesPort): Route[] {
  return [
    {
      contract: READ.contract,
      async handle(request, response, params) {
        const site = request.headersDistinct["sec-fetch-site"];
        if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
          return sendProblem(response, 403, "forbidden");
        }
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const courseId = idOf(params?.courseId);
        if (courseId === null) return sendProblem(response, 404, "not_found");
        await guarded(response, READ.contract.id, async () =>
          send(response, READ, await port.read(token, courseId)),
        );
      },
    },
    {
      contract: WRITE.contract,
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
          WRITE.contract.request.maxBodyBytes!,
          BODY_TIMEOUT_MS,
        );
        if (!raw.ok) return refuse(response, raw.status, raw.reason);
        const json = parseJson(raw.bytes);
        if (!json.ok) return sendProblem(response, 400, "invalid_json");
        if (
          !Value.Check(WRITE.contract.request.body!, json.value) ||
          !numbersWithinBounds(json.value as PassingRulesInput)
        ) {
          return sendProblem(response, 422, "invalid_input");
        }
        const courseId = idOf(params?.courseId);
        if (courseId === null) return sendProblem(response, 404, "not_found");
        const rules = json.value as PassingRulesInput;
        await guarded(response, WRITE.contract.id, async () =>
          send(response, WRITE, await port.write(token, courseId, rules)),
        );
      },
    },
  ];
}

/** The routes over main's application withActor. */
export function createTeacherCoursePassingRulesRoutesFor(main: { withActor: WithActor }): Route[] {
  return createTeacherCoursePassingRulesRoutes(createCoursePassingRulesPort(main.withActor));
}
