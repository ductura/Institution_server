// SRV-PLAN-DORADE (Ductus#2071): the HTTP side of
// work.marked-revision-plans.post, work.revision-plan-marks.get and
// work.revision-plan-review.post. The caller comes from the session cookie,
// the work and the plan from the path; the database decides access, so
// another's, the other side and a malformed id are the same 404 (C-23). A body
// the contract refuses, and a text that is not NFC or carries a control or
// bidirectional character, are 422 before the database. A log line carries the
// route and one closed code, never a text or an id.
import { Value } from "@sinclair/typebox/value";
import type { ServerResponse } from "node:http";

import {
  isWorkId,
  markedRevisionPlansPost,
  revisionPlanMarksGet,
  revisionPlanReviewPost,
  workIdFromPath,
  type RouteContract,
} from "../../contracts/index.ts";
import { withWork, type WithActor } from "../../database/index.ts";
import { liveSessionTokenFromCookie, recordActivity } from "../../session/index.ts";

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

import {
  createMarkedPlan,
  readMarks,
  refusalOf,
  requestReview,
  type MarkedItemInput,
  type Refusal,
} from "./store.ts";

const BODY_TIMEOUT_MS = 5_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const BIDI = /[\u202a-\u202e\u2066-\u2069]/u;
// White_Space plus zero width, as collaboration.is_revision_text: a message needs a visible character.
const VISIBLE =
  /[^\u0009-\u000D\u0020\u0085\u00A0\u1680\u2000-\u200D\u2028\u2029\u202F\u205F\u2060\u3000\uFEFF]/u;

/** NFC, no control character but newline and tab, no bidirectional control: the server's part of the text rule. */
export function isCleanText(value: string): boolean {
  return (
    value === value.normalize("NFC") &&
    !/\p{Cc}/u.test(value.replace(/[\n\t]/gu, "")) &&
    !BIDI.test(value)
  );
}

/** A review message: null, or a clean text with a visible character. */
export function isMessage(value: unknown): value is string | null {
  return value === null || (typeof value === "string" && isCleanText(value) && VISIBLE.test(value));
}

/** No request named twice in one plan (the database checks it again). */
export function requestsDistinct(items: readonly MarkedItemInput[]): boolean {
  const named = items.flatMap((item) => (item.requestId ? [item.requestId] : []));
  return new Set(named).size === named.length;
}

function refusal(response: ServerResponse, status: Refusal["status"] | "unavailable"): void {
  if (status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
  if (status === "not_found") return sendProblem(response, 404, "not_found");
  if (status === "invalid_input") return sendProblem(response, 422, "invalid_input");
  if (status === "conflict") return sendProblem(response, 409, "conflict");
  sendProblem(response, 503, "unavailable");
}

/** A closed refusal of the database is answered; anything else is reported and 503. */
function failed(response: ServerResponse, route: string, error: unknown): void {
  const known = refusalOf(error);
  if (known !== null) return refusal(response, known.status);
  reportServerError("route", error, requestIdOf(response), route);
  sendProblem(response, 503, "unavailable");
}

function unexpected(response: ServerResponse, route: string): void {
  reportServerError(
    "route",
    new Error("revision plan result unavailable"),
    requestIdOf(response),
    route,
  );
  sendProblem(response, 503, "unavailable");
}

/** The work id of the path, or null: one that is not a work id is the same 404 as another's work. */
function workOf(segment: string | undefined): string | null {
  const id = workIdFromPath(segment ?? "");
  return id !== null && isWorkId(id) ? id : null;
}

/** The checked JSON body of a write, or null once the answer has been sent. */
async function bodyOf(
  request: Parameters<Route["handle"]>[0],
  response: ServerResponse,
  contract: RouteContract,
): Promise<Record<string, unknown> | null> {
  const types = request.headersDistinct["content-type"];
  if (types?.length !== 1 || types[0]?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    refuse(response, 415, "unsupported_media_type");
    return null;
  }
  const raw = await readBodyWithLimit(request, contract.request.maxBodyBytes!, BODY_TIMEOUT_MS);
  if (!raw.ok) {
    refuse(response, raw.status, raw.reason);
    return null;
  }
  const json = parseJson(raw.bytes);
  if (!json.ok) {
    sendProblem(response, 400, "invalid_json");
    return null;
  }
  if (!Value.Check(contract.request.body!, json.value)) {
    sendProblem(response, 422, "invalid_input");
    return null;
  }
  return json.value as Record<string, unknown>;
}

export function createRevisionPlanMarksRoutes(withActor: WithActor): Route[] {
  const active = (token: string) => void recordActivity(token, withActor).catch(() => undefined);
  return [
    {
      contract: markedRevisionPlansPost,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const body = await bodyOf(request, response, markedRevisionPlansPost);
        if (body === null) return;
        const documentId = workOf(params?.documentId);
        if (documentId === null) return sendProblem(response, 404, "not_found");
        const { revision, items, requestKey } = body as {
          revision: number;
          items: MarkedItemInput[];
          requestKey?: string;
        };
        if (!items.every((item) => isCleanText(item.text)) || !requestsDistinct(items)) {
          return sendProblem(response, 422, "invalid_input");
        }
        try {
          const answer = await withWork(withActor, token, documentId, (tx, { id }) =>
            createMarkedPlan(tx, id, revision, items, requestKey?.toLowerCase()),
          );
          if (answer.status !== "ok") return unexpected(response, markedRevisionPlansPost.id);
          sendJson(response, 201, answer.plan);
        } catch (error) {
          // Only a request key used for other content conflicts here; the route has no 409.
          if (refusalOf(error)?.status === "conflict") {
            return sendProblem(response, 422, "invalid_input");
          }
          return failed(response, markedRevisionPlansPost.id, error);
        }
        active(token);
      },
    },
    {
      contract: revisionPlanMarksGet,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const documentId = workOf(params?.documentId);
        if (documentId === null) return sendProblem(response, 404, "not_found");
        try {
          const answer = await withWork(withActor, token, documentId, (tx, { id }) =>
            readMarks(tx, id),
          );
          if (answer.status !== "ok") return unexpected(response, revisionPlanMarksGet.id);
          sendJson(response, 200, { marks: answer.marks, reviews: answer.reviews });
        } catch (error) {
          failed(response, revisionPlanMarksGet.id, error);
        }
      },
    },
    {
      contract: revisionPlanReviewPost,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const body = await bodyOf(request, response, revisionPlanReviewPost);
        if (body === null) return;
        const documentId = workOf(params?.documentId);
        const planId = params?.planId;
        if (documentId === null || planId === undefined || !UUID.test(planId)) {
          return sendProblem(response, 404, "not_found");
        }
        if (!isMessage(body.message)) return sendProblem(response, 422, "invalid_input");
        try {
          const answer = await withWork(withActor, token, documentId, (tx, { id }) =>
            requestReview(tx, id, planId, body.message as string | null),
          );
          if (answer.status !== "ok") return unexpected(response, revisionPlanReviewPost.id);
          sendJson(response, 201, answer.review);
        } catch (error) {
          return failed(response, revisionPlanReviewPost.id, error);
        }
        active(token);
      },
    },
  ];
}

/** The routes over main's application withActor. */
export function createRevisionPlanMarksRoutesFor(main: { withActor: WithActor }): Route[] {
  return createRevisionPlanMarksRoutes(main.withActor);
}

// The store alone, for the test over the real functions.
export { createMarkedPlan, readMarks, requestReview } from "./store.ts";
