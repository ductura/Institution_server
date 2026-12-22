// SRV-ED-1 (Ductus#2071): the HTTP side of teacher.comment-bank-usage.get,
// teacher.comment-bank-use.post, work.revision-plans.get|post and
// work.revision-plan-steps.post. The caller comes from the session cookie, the
// work, plan, item and template from the path; the database decides access, so
// another's and a malformed id are the same 404 (C-23). A body the contract
// refuses is 422 before the database.
import { Value } from "@sinclair/typebox/value";
import type { ServerResponse } from "node:http";

import {
  isWorkId,
  revisionPlanStepsPost,
  revisionPlansGet,
  revisionPlansPost,
  teacherCommentBankUsageGet,
  teacherCommentBankUsePost,
  workIdFromPath,
  type RouteContract,
} from "../../contracts/index.ts";
import {
  createTeacherEditorStore,
  type StepInput,
  type TeacherEditorStore,
  type WithActor,
} from "../../database/index.ts";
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

const BODY_TIMEOUT_MS = 5_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const BIDI = /[‪-‮⁦-⁩]/u;

/** NFC, no control character but newline and tab, no bidirectional control: the server's part of the text rule. */
export function isCleanText(value: string): boolean {
  return (
    value === value.normalize("NFC") &&
    !/\p{Cc}/u.test(value.replace(/[\n\t]/gu, "")) &&
    !BIDI.test(value)
  );
}

type Refusal = "unauthenticated" | "not_found" | "invalid_input" | "conflict" | "unavailable";

function refusal(response: ServerResponse, status: Refusal): void {
  if (status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
  if (status === "not_found") return sendProblem(response, 404, "not_found");
  if (status === "invalid_input") return sendProblem(response, 422, "invalid_input");
  if (status === "conflict") return sendProblem(response, 409, "conflict");
  sendProblem(response, 503, "unavailable");
}

function unavailable(response: ServerResponse, route: string, error: unknown): void {
  reportServerError("route", error, requestIdOf(response), route);
  sendProblem(response, 503, "unavailable");
}

/** The work id of the path, or null: one that is not a work id is the same 404 as another's work. */
function workOf(segment: string | undefined): string | null {
  const id = workIdFromPath(segment ?? "");
  return id !== null && isWorkId(id) ? id : null;
}

const idOf = (segment: string | undefined): string | null =>
  segment !== undefined && UUID.test(segment) ? segment : null;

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

/** Whether a step's text agrees with its kind and state (the database checks it again). */
export function isStepShape(input: StepInput): boolean {
  const text = input.text ?? null;
  if (text !== null && !isCleanText(text)) return false;
  if (input.kind === "response") return input.state === "revised" || input.state === "kept";
  if (input.state === "accepted") return text === null;
  return input.state === "returned" && text !== null;
}

export function createTeacherEditorRoutes(
  store: TeacherEditorStore,
  withActor?: WithActor,
): Route[] {
  const active = (token: string) => {
    if (withActor !== undefined) void recordActivity(token, withActor).catch(() => undefined);
  };
  return [
    {
      contract: teacherCommentBankUsageGet,
      async handle(request, response) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        try {
          // Without the header the list has the own entries alone, as teacher.comment-bank.get does.
          const answer = await (request.headers.prefer === "include-shared-entries"
            ? store.bankUsage(token)
            : store.usage(token));
          if (answer.status !== "ok") return refusal(response, answer.status);
          sendJson(response, 200, { entries: answer.entries });
        } catch (error) {
          unavailable(response, teacherCommentBankUsageGet.id, error);
        }
      },
    },
    {
      contract: teacherCommentBankUsePost,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const id = idOf(params?.entryId);
        if (id === null) return sendProblem(response, 404, "not_found");
        try {
          const answer = await store.recordUse(token, id);
          if (answer.status !== "ok") return refusal(response, answer.status);
          sendJson(response, 200, answer.entry);
        } catch (error) {
          return unavailable(response, teacherCommentBankUsePost.id, error);
        }
        active(token);
      },
    },
    {
      contract: revisionPlansGet,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const documentId = workOf(params?.documentId);
        if (documentId === null) return sendProblem(response, 404, "not_found");
        try {
          const answer = await store.plans(token, documentId);
          if (answer.status !== "ok") return refusal(response, answer.status);
          if (request.headers.prefer === "include-plan-sources")
            return sendJson(response, 200, { plans: answer.plans, linked: true });
          // Older clients reject unknown response fields.
          const plans = answer.plans.map((plan) => ({
            ...plan,
            items: plan.items.map(({ threadId: _source, ...item }) => item),
          }));
          sendJson(response, 200, { plans });
        } catch (error) {
          unavailable(response, revisionPlansGet.id, error);
        }
      },
    },
    {
      contract: revisionPlansPost,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const body = await bodyOf(request, response, revisionPlansPost);
        if (body === null) return;
        const documentId = workOf(params?.documentId);
        if (documentId === null) return sendProblem(response, 404, "not_found");
        const { revision, items, requestKey } = body as {
          revision: number;
          requestKey?: string;
          items: { text: string; nodeId?: string | null; threadId?: string }[];
        };
        if (!items.every((item) => isCleanText(item.text))) {
          return sendProblem(response, 422, "invalid_input");
        }
        try {
          const answer = await store.createPlan(
            token,
            documentId,
            revision,
            items,
            requestKey?.toLowerCase(),
          );
          // Only a request key used for other content conflicts here; the route has no 409.
          if (answer.status === "conflict") return refusal(response, "invalid_input");
          if (answer.status !== "ok") return refusal(response, answer.status);
          sendJson(response, 201, answer.plan);
        } catch (error) {
          return unavailable(response, revisionPlansPost.id, error);
        }
        active(token);
      },
    },
    {
      contract: revisionPlanStepsPost,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const body = await bodyOf(request, response, revisionPlanStepsPost);
        if (body === null) return;
        const documentId = workOf(params?.documentId);
        const planId = idOf(params?.planId);
        const itemId = idOf(params?.itemId);
        if (documentId === null || planId === null || itemId === null) {
          return sendProblem(response, 404, "not_found");
        }
        const { requestKey, ...input } = body as unknown as StepInput & { requestKey?: string };
        if (!isStepShape(input)) return sendProblem(response, 422, "invalid_input");
        try {
          const answer = await store.addStep(
            token,
            documentId,
            planId,
            itemId,
            { kind: input.kind, state: input.state, text: input.text ?? null },
            requestKey?.toLowerCase(),
          );
          if (answer.status !== "ok") return refusal(response, answer.status);
          sendJson(response, 201, answer.step);
        } catch (error) {
          return unavailable(response, revisionPlanStepsPost.id, error);
        }
        active(token);
      },
    },
  ];
}

/** The routes over main's application withActor. */
export function createTeacherEditorRoutesFor(main: { withActor: WithActor }): Route[] {
  return createTeacherEditorRoutes(createTeacherEditorStore(main.withActor), main.withActor);
}
