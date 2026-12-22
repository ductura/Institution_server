// SRV-1703 (M6.7, Ductus#2052; D-51, N-03, N-05): the HTTP edge of a teacher's
// delayed comments, the comment bank and the changes since the last review.
// The edge only, as work-messages.ts: a live session cookie (401), the ids of
// the path decoded once (one that is not an id is the same 404 as another's
// work, C-23), for a POST the media type, the bounded body and its shape,
// then server/database/comment-delay (and the saved templates of
// server/database/teacher-notes for the bank). The database decides who may;
// a refusal of the relation is 404, and a student or another teacher never
// learns that a draft, a bank entry or a review mark exists. A throw is 503
// and reported.
import type { IncomingMessage, ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";
import { Type, type TSchema } from "@sinclair/typebox";

import {
  COURSE_NOT_TAUGHT,
  COURSE_NOT_TAUGHT_KEY,
  isWorkId,
  ROUTES,
  workIdFromPath,
} from "../../contracts/index.ts";
import {
  createCommentDelay,
  createReplaySource,
  createTeacherNotes,
  type CommentDelay,
  type CommentKind,
  type CommentDelayRefusal,
  type CommentTemplate,
  type TeacherNotes,
  type WithActor,
} from "../../database/index.ts";
import { compareStructuredWorkVersions, compareWorkVersions } from "../../evidence/index.ts";
import {
  createEditStepsV1OnV2Replayer,
  createEditStepsV1Replayer,
  createEditStepsV3Replayer,
  createEditStepsV4Replayer,
  createEditStepsV5Replayer,
  type InstitutionEvidencePayloadReader,
} from "../../external/storage/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import {
  parseJson,
  readBodyWithLimit,
  refuse,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  sendProblemWith,
  type Route,
} from "../index.ts";

const find = (id: string) => {
  const found = ROUTES.find((route) => route.id === id);
  if (found === undefined) throw new Error(`no contract ${id}`);
  return found;
};
const DRAFTS_GET = find("work.comment-drafts.get");
const DRAFTS_POST = find("work.comment-drafts.post");
const DRAFTS_SECOND_POST = find("work.comment-drafts-second.post");
const DRAFT_DELETE = find("work.comment-draft.delete");
const PUBLISH = find("work.comments.publish.post");
const PUBLISH_SELECTED = find("work.comments.publish-selected.post");
const BANK_GET = find("teacher.comment-bank.get");
const BANK_POST = find("teacher.comment-bank.post");
const BANK_PUT = find("teacher.comment-bank-entry.put");
const BANK_DELETE = find("teacher.comment-bank.delete");
const REVIEW = find("work.review.post");
const CHANGES = find("work.changes-since-review.get");
const STRUCTURED_CHANGES = find("work.changes-since-review-structured.get");
const SUBMITTED_ROUND = find("work.submitted-round.get");

const BODY_TIMEOUT_MS = 5_000;
const BIDI = /[‪-‮⁦-⁩]/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

type Status = CommentDelayRefusal["status"];

/** One spec for saving and replacing: the routes share it. */
const BANK_INVALID_INPUT = BANK_POST.errors.find((e) => e.status === 422)!;

/** 422 for a course the caller does not teach, whether it exists, is foreign or is unknown. */
const courseNotTaught = (response: ServerResponse) =>
  sendProblemWith(response, BANK_INVALID_INPUT, {
    reason: COURSE_NOT_TAUGHT,
    reasonKey: COURSE_NOT_TAUGHT_KEY,
  });

/** Answers a closed refusal of a port with its status and problem code. */
function refusalOf(response: ServerResponse, status: Status): void {
  if (status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
  if (status === "not_found") return sendProblem(response, 404, "not_found");
  if (status === "invalid") return sendProblem(response, 422, "invalid_input");
  if (status === "conflict") return sendProblem(response, 409, "conflict");
  return sendProblem(response, 503, "unavailable");
}

function unavailable(response: ServerResponse, route: string, error: unknown): void {
  reportServerError("route", error, requestIdOf(response), route);
  sendProblem(response, 503, "unavailable");
}

/** The id of a path segment, or null: anything else is the same 404 as another's. */
function idOf(segment: string | undefined): string | null {
  const id = workIdFromPath(segment ?? "");
  return id !== null && UUID.test(id) ? id : null;
}

/** NFC, no control character but newline and tab, no bidi control: the server's side of a comment text. */
const wellFormed = (text: string) =>
  text === text.normalize("NFC") &&
  !/\p{Cc}/u.test(text.replace(/[\n\t]/gu, "")) &&
  !BIDI.test(text);

/** The body of a POST: its media type, its size and its shape, or the answer sent. */
async function readJson<T>(
  request: IncomingMessage,
  response: ServerResponse,
  contract: { request: { maxBodyBytes?: number; body?: TSchema } },
): Promise<T | null> {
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
  return json.value as T;
}

/** readJson, and the text rule. */
async function readBody<T extends { text: string }>(
  request: IncomingMessage,
  response: ServerResponse,
  contract: { request: { maxBodyBytes?: number; body?: TSchema } },
): Promise<T | null> {
  const body = await readJson<T>(request, response, contract);
  if (body === null) return null;
  if (!wellFormed(body.text)) {
    sendProblem(response, 422, "invalid_input");
    return null;
  }
  return body;
}

function noContent(response: ServerResponse): void {
  response.writeHead(204, { "cache-control": "no-store" });
  response.end();
}

/** A step that reads the session and the work id of a route, or answers and gives null. */
function sessionAndWork(
  request: IncomingMessage,
  response: ServerResponse,
  params: Record<string, string> | undefined,
  mutation: boolean,
): { token: string; documentId: string } | null {
  const token = liveSessionTokenFromCookie(request.headers.cookie);
  if (token === undefined) {
    if (mutation) refuse(response, 401, "unauthorized");
    else sendProblem(response, 401, "unauthorized");
    return null;
  }
  const documentId = workIdFromPath(params?.documentId ?? "");
  if (documentId === null || !isWorkId(documentId)) {
    if (mutation) refuse(response, 404, "not_found");
    else sendProblem(response, 404, "not_found");
    return null;
  }
  return { token, documentId };
}

export function createCommentDraftRoutes(delay: CommentDelay): Route[] {
  return [
    {
      contract: DRAFTS_GET,
      async handle(request, response, params) {
        const scope = sessionAndWork(request, response, params, false);
        if (scope === null) return;
        try {
          const answer = await delay.listDrafts(scope.token, scope.documentId);
          if (answer.status === "ok") return sendJson(response, 200, { drafts: answer.drafts });
          return refusalOf(response, answer.status);
        } catch (error) {
          return unavailable(response, DRAFTS_GET.id, error);
        }
      },
    },
    {
      contract: DRAFTS_POST,
      async handle(request, response, params) {
        const scope = sessionAndWork(request, response, params, true);
        if (scope === null) return;
        const body = await readBody<
          { text: string; anchor: Record<string, unknown> } | { text: string; threadId: string }
        >(request, response, DRAFTS_POST);
        if (body === null) return;
        try {
          if ("anchor" in body) {
            const answer = await delay.createDraft(
              scope.token,
              scope.documentId,
              body.text,
              body.anchor,
            );
            if (answer.status === "ok")
              return sendJson(response, 201, { threadId: answer.threadId });
            return refusalOf(response, answer.status);
          }
          const threadId = idOf(body.threadId);
          if (threadId === null) return sendProblem(response, 404, "not_found");
          const answer = await delay.replyDraft(scope.token, scope.documentId, threadId, body.text);
          if (answer.status === "ok")
            return sendJson(response, 201, { commentId: answer.commentId });
          return refusalOf(response, answer.status);
        } catch (error) {
          return unavailable(response, DRAFTS_POST.id, error);
        }
      },
    },
    {
      contract: DRAFTS_SECOND_POST,
      async handle(request, response, params) {
        const scope = sessionAndWork(request, response, params, true);
        if (scope === null) return;
        const body = await readBody<{
          text: string;
          anchor: Record<string, unknown> | null;
          kind?: CommentKind | null;
        }>(request, response, DRAFTS_SECOND_POST);
        if (body === null) return;
        try {
          const answer = await delay.createDraftWithKind(
            scope.token,
            scope.documentId,
            body.text,
            body.anchor,
            body.kind ?? null,
          );
          if (answer.status === "ok") return sendJson(response, 201, { threadId: answer.threadId });
          return refusalOf(response, answer.status);
        } catch (error) {
          return unavailable(response, DRAFTS_SECOND_POST.id, error);
        }
      },
    },
    {
      contract: DRAFT_DELETE,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const commentId = idOf(params?.commentId);
        if (commentId === null) return refuse(response, 404, "not_found");
        try {
          const answer = await delay.discardDraft(token, commentId);
          if (answer.status === "ok") return noContent(response);
          return refusalOf(response, answer.status);
        } catch (error) {
          return unavailable(response, DRAFT_DELETE.id, error);
        }
      },
    },
    {
      contract: PUBLISH,
      async handle(request, response, params) {
        const scope = sessionAndWork(request, response, params, true);
        if (scope === null) return;
        try {
          const answer = await delay.publish(scope.token, scope.documentId);
          if (answer.status === "ok")
            return sendJson(response, 200, { published: answer.published });
          return refusalOf(response, answer.status);
        } catch (error) {
          return unavailable(response, PUBLISH.id, error);
        }
      },
    },
    {
      contract: PUBLISH_SELECTED,
      async handle(request, response, params) {
        const scope = sessionAndWork(request, response, params, true);
        if (scope === null) return;
        const body = await readJson<{ draftIds: string[] }>(request, response, PUBLISH_SELECTED);
        if (body === null) return;
        try {
          const answer = await delay.publishListed(scope.token, scope.documentId, body.draftIds);
          if (answer.status === "ok")
            return sendJson(response, 200, { published: answer.published });
          return refusalOf(response, answer.status);
        } catch (error) {
          return unavailable(response, PUBLISH_SELECTED.id, error);
        }
      },
    },
  ];
}

type BankBody = {
  text: string;
  kind: "must" | "sugg" | "q" | "praise";
  label?: string | null;
  category?: "structure" | "citation" | "language" | "content" | null;
  sharedCourseId?: string | null;
};

/** readBody, and the label rule: NFC and no bidi control (the rest is the contract's). */
async function readBankBody(
  request: IncomingMessage,
  response: ServerResponse,
  contract: { request: { maxBodyBytes?: number; body?: TSchema } },
): Promise<BankBody | null> {
  const body = await readBody<BankBody>(request, response, contract);
  if (body === null) return null;
  const label = body.label;
  if (
    label !== undefined &&
    label !== null &&
    (label !== label.normalize("NFC") || BIDI.test(label))
  ) {
    sendProblem(response, 422, "invalid_input");
    return null;
  }
  return body;
}

const bankEntryOf = (entry: CommentTemplate) => ({
  id: entry.templateId,
  kind: entry.kind,
  text: entry.body,
  label: entry.label,
  category: entry.category,
  createdAt: entry.createdAt,
});

export function createCommentBankRoutes(notes: TeacherNotes): Route[] {
  return [
    {
      contract: BANK_GET,
      async handle(request, response) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        try {
          if (request.headers.prefer === "include-shared-entries") {
            const bank = await notes.listBank(token);
            if (bank.status !== "ok") return refusalOf(response, bank.status);
            return sendJson(response, 200, {
              entries: bank.items.map((entry) => ({
                ...bankEntryOf(entry),
                sharedCourseId: entry.sharedCourseId,
                mine: entry.mine,
              })),
            });
          }
          // Older clients reject unknown response fields and take every entry for the caller's own.
          const answer = await notes.listTemplates(token);
          if (answer.status !== "ok") return refusalOf(response, answer.status);
          return sendJson(response, 200, { entries: answer.items.map(bankEntryOf) });
        } catch (error) {
          return unavailable(response, BANK_GET.id, error);
        }
      },
    },
    {
      contract: BANK_POST,
      async handle(request, response) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const body = await readBankBody(request, response, BANK_POST);
        if (body === null) return;
        try {
          const answer = await notes.createTemplate(
            token,
            body.text,
            body.kind,
            body.label ?? null,
            body.category ?? null,
            body.sharedCourseId ?? null,
          );
          if (answer.status === "created") {
            return sendJson(response, 201, { id: answer.id, createdAt: answer.createdAt });
          }
          if (answer.status === "course_not_taught") return courseNotTaught(response);
          return refusalOf(response, answer.status);
        } catch (error) {
          return unavailable(response, BANK_POST.id, error);
        }
      },
    },
    {
      contract: BANK_PUT,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const entryId = idOf(params?.entryId);
        // A path that is no id is the same 404 as another's entry or a missing one.
        if (entryId === null) return refuse(response, 404, "not_found");
        const body = await readBankBody(request, response, BANK_PUT);
        if (body === null) return;
        try {
          const answer = await notes.updateTemplate(
            token,
            entryId,
            body.text,
            body.kind,
            body.label ?? null,
            body.category ?? null,
            // Absent leaves the sharing as it is, so that a client that does not know it does not end it.
            body.sharedCourseId,
          );
          if (answer.status === "updated") return noContent(response);
          if (answer.status === "course_not_taught") return courseNotTaught(response);
          return refusalOf(response, answer.status);
        } catch (error) {
          return unavailable(response, BANK_PUT.id, error);
        }
      },
    },
    {
      contract: BANK_DELETE,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const entryId = idOf(params?.entryId);
        if (entryId === null) return refuse(response, 404, "not_found");
        try {
          const answer = await notes.deleteTemplate(token, entryId);
          if (answer.status === "deleted") return noContent(response);
          return refusalOf(response, answer.status);
        } catch (error) {
          return unavailable(response, BANK_DELETE.id, error);
        }
      },
    },
  ];
}

/**
 * The two submissions a round compares (V11-RUNDA-PREDANE): from the last one
 * the teacher had when marking the work reviewed (at or before the mark) to the
 * last one of the work. Never the current revision: what the student writes
 * after a submission is not in a round. null where there is no such submission.
 */
function roundOf(state: {
  readonly reviewedRevision: number | null;
  readonly submittedRevisions: readonly number[];
}): { fromRevision: number | null; toRevision: number | null } {
  const { reviewedRevision, submittedRevisions } = state;
  const last = (revisions: readonly number[]) =>
    revisions.length === 0 ? null : Math.max(...revisions);
  return {
    fromRevision:
      reviewedRevision === null
        ? null
        : last(submittedRevisions.filter((revision) => revision <= reviewedRevision)),
    toRevision: last(submittedRevisions),
  };
}

/** What the comparison needs besides the session: the storage of every institution. */
export type ChangesDeps = { readonly payloads: InstitutionEvidencePayloadReader };

type CompareSubmitted = (
  documentId: string,
  from: number,
  to: number,
) => ReturnType<typeof compareStructuredWorkVersions>;

function submittedChangesRoute(
  contract: Route["contract"],
  delay: CommentDelay,
  compareFor: (token: string) => CompareSubmitted,
): Route {
  return {
    contract,
    async handle(request, response, params) {
      const scope = sessionAndWork(request, response, params, false);
      if (scope === null) return;
      try {
        const state = await delay.reviewState(scope.token, scope.documentId);
        if (state.status !== "ok") return refusalOf(response, state.status);
        const { reviewedRevision, reviewedAt, currentRevision } = state;
        const { fromRevision, toRevision } = roundOf(state);
        const head = { reviewedRevision, reviewedAt, currentRevision, fromRevision, toRevision };
        // No submitted range means no comparison and no access log row.
        if (fromRevision === null || toRevision === null || toRevision <= fromRevision) {
          return sendJson(response, 200, { ...head, changed: false, blocks: [], moves: [] });
        }
        const result = await compareFor(scope.token)(scope.documentId, fromRevision, toRevision);
        if (result.status === "ok") {
          return sendJson(response, 200, {
            ...head,
            changed:
              result.moves.length > 0 ||
              result.blocks.some((block) => block.change !== "unchanged"),
            blocks: result.blocks,
            moves: result.moves,
          });
        }
        if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (result.status === "not_found") return sendProblem(response, 404, "not_found");
        if (result.status === "unavailable") {
          reportServerError(
            "route",
            new Error(`changes unavailable: ${result.reason}`),
            requestIdOf(response),
            contract.id,
          );
        }
        return sendProblem(response, 503, "unavailable");
      } catch (error) {
        return unavailable(response, contract.id, error);
      }
    },
  };
}

// ARH-C1: the optional body of work.review.post names the revision the teacher
// has seen. The contract only describes it (the route's description): a body on
// a route that had none is a breaking change there, and so is a new 400, 415 or
// 422. Hence no body and {} are the call as it was, and a body that is anything
// else than this shape is the route's 409, never a mark of the current revision.
const REVIEW_MAX_BODY_BYTES = 16_384;
const SeenRevision = Type.Object(
  {
    reviewedRevision: Type.Optional(Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER })),
  },
  { additionalProperties: false },
);

/** The seen revision, undefined when the call names none, or null after the answer is sent. */
async function readSeenRevision(
  request: IncomingMessage,
  response: ServerResponse,
): Promise<{ seenRevision: number | undefined } | null> {
  const raw = await readBodyWithLimit(request, REVIEW_MAX_BODY_BYTES, BODY_TIMEOUT_MS);
  if (!raw.ok) {
    refuse(response, raw.status, raw.reason);
    return null;
  }
  if (raw.bytes.length === 0) return { seenRevision: undefined };
  const types = request.headersDistinct["content-type"];
  const isJson =
    types?.length === 1 && types[0]?.split(";")[0]?.trim().toLowerCase() === "application/json";
  const json = isJson ? parseJson(raw.bytes) : null;
  if (json === null || !json.ok || !Value.Check(SeenRevision, json.value)) {
    sendProblem(response, 409, "conflict");
    return null;
  }
  return { seenRevision: json.value.reviewedRevision };
}

export function createWorkReviewRoutes(
  delay: CommentDelay,
  compareFor: (token: string) => { compare: CompareSubmitted; compareStructured: CompareSubmitted },
): Route[] {
  return [
    {
      contract: REVIEW,
      async handle(request, response, params) {
        const scope = sessionAndWork(request, response, params, true);
        if (scope === null) return;
        const body = await readSeenRevision(request, response);
        if (body === null) return;
        try {
          const answer = await delay.markReviewed(scope.token, scope.documentId, body.seenRevision);
          if (answer.status === "ok") {
            return sendJson(response, 200, {
              reviewedRevision: answer.reviewedRevision,
              reviewedAt: answer.reviewedAt,
            });
          }
          return refusalOf(response, answer.status);
        } catch (error) {
          return unavailable(response, REVIEW.id, error);
        }
      },
    },
    submittedChangesRoute(CHANGES, delay, (token) => compareFor(token).compare),
    submittedChangesRoute(
      STRUCTURED_CHANGES,
      delay,
      (token) => compareFor(token).compareStructured,
    ),
    {
      contract: SUBMITTED_ROUND,
      async handle(request, response, params) {
        const scope = sessionAndWork(request, response, params, false);
        if (scope === null) return;
        try {
          const range = await delay.submittedRound(scope.token, scope.documentId);
          if (range.status !== "ok") return refusalOf(response, range.status);
          const { fromRevision, toRevision } = range;
          if (fromRevision === null || toRevision === null) {
            return sendJson(response, 200, {
              fromRevision,
              toRevision,
              changed: false,
              blocks: [],
            });
          }
          const result = await compareFor(scope.token).compare(
            scope.documentId,
            fromRevision,
            toRevision,
          );
          if (result.status === "ok") {
            return sendJson(response, 200, {
              fromRevision,
              toRevision,
              changed: result.blocks.some((block) => block.change !== "unchanged"),
              blocks: result.blocks,
            });
          }
          if (result.status === "unauthenticated" || result.status === "not_found") {
            return refusalOf(response, result.status);
          }
          if (result.status === "unavailable") {
            return unavailable(
              response,
              SUBMITTED_ROUND.id,
              new Error(`submitted round unavailable: ${result.reason}`),
            );
          }
          return sendProblem(response, 503, "unavailable");
        } catch (error) {
          return unavailable(response, SUBMITTED_ROUND.id, error);
        }
      },
    },
  ];
}

/** All routes over main's application withActor and the storage of every institution. */
export function createCommentRoutesFor(main: { withActor: WithActor }, deps: ChangesDeps): Route[] {
  const delay = createCommentDelay(main.withActor);
  return [
    ...createCommentDraftRoutes(delay),
    ...createCommentBankRoutes(createTeacherNotes(main.withActor)),
    ...createWorkReviewRoutes(delay, (token) => {
      const replay = {
        source: createReplaySource(main.withActor, token),
        payloads: deps.payloads,
        replayers: {
          v1: createEditStepsV1Replayer(),
          v2: createEditStepsV1OnV2Replayer(),
          v3: createEditStepsV3Replayer(),
          v4: createEditStepsV4Replayer(),
          v5: createEditStepsV5Replayer(),
        },
      };
      return {
        compare: (documentId, from, to) => compareWorkVersions(replay, documentId, from, to),
        compareStructured: (documentId, from, to) =>
          compareStructuredWorkVersions(replay, documentId, from, to),
      };
    }),
  ];
}
