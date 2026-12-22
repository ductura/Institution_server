// SRV-PREDANO-2 (Ductus#2071, LAB-EDITOR c.7667121802): the HTTP edge of the
// mentor's own questions for the defence of a submitted work, over the port of
// server/database/teacher-defence-questions. The edge only, as teacher-notes/:
// a live session cookie (401), the id of the path decoded once (one that is
// not an id is the same 404 as another's work, C-23), for a POST the media
// type, the bounded body and its shape, then the port. The RPCs decide who
// may: only a teacher of the work, and only their own questions; a refusal of
// the relation is 404, so a student or another teacher never learns that a
// question exists. The answer carries only the caller's questions and nothing
// of the work. A throw is 503 and reported.
import type { IncomingMessage, ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import { isWorkId, ROUTES, workIdFromPath } from "../../contracts/index.ts";
import {
  createTeacherDefenceQuestions,
  type TeacherDefenceQuestions,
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

const find = (id: string) => {
  const found = ROUTES.find((route) => route.id === id);
  if (found === undefined) throw new Error(`no contract ${id}`);
  return found;
};
const LIST = find("teacher.defence-questions.get");
const WRITE = find("teacher.defence-questions.post");
const LIST_BODY = LIST.responses.find((response) => response.status === 200)!.body!;

const BODY_TIMEOUT_MS = 5_000;
const BIDI = /[‪-‮⁦-⁩]/u;

type Status = "unauthenticated" | "not_found" | "invalid" | "unavailable";
type QuestionBody = {
  text: string;
  anchor: Record<string, unknown> | null;
  requestKey?: string;
};

/** Answers a closed refusal of the port with its status and problem code. */
function refusalOf(response: ServerResponse, status: Status): void {
  if (status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
  if (status === "not_found") return sendProblem(response, 404, "not_found");
  if (status === "invalid") return sendProblem(response, 422, "invalid_input");
  return sendProblem(response, 503, "unavailable");
}

function unavailable(response: ServerResponse, route: string, error: unknown): void {
  reportServerError("route", error, requestIdOf(response), route);
  sendProblem(response, 503, "unavailable");
}

/** NFC, no control character but newline and tab, no bidi control: the server's side of a question. */
const wellFormed = (text: string) =>
  text === text.normalize("NFC") &&
  !/\p{Cc}/u.test(text.replace(/[\n\t]/gu, "")) &&
  !BIDI.test(text);

/** The session and the work of a route, or the answer sent and null. */
function sessionAndWork(
  request: IncomingMessage,
  response: ServerResponse,
  params: Record<string, string> | undefined,
  mutation: boolean,
): { token: string; documentId: string } | null {
  const answer = mutation ? refuse : sendProblem;
  const token = liveSessionTokenFromCookie(request.headers.cookie);
  if (token === undefined) {
    answer(response, 401, "unauthorized");
    return null;
  }
  const documentId = workIdFromPath(params?.documentId ?? "");
  if (documentId === null || !isWorkId(documentId)) {
    answer(response, 404, "not_found");
    return null;
  }
  return { token, documentId };
}

/** The body of a POST: its media type, its size, its shape and the text rule, or the answer sent. */
async function readQuestion(
  request: IncomingMessage,
  response: ServerResponse,
): Promise<QuestionBody | null> {
  const types = request.headersDistinct["content-type"];
  if (types?.length !== 1 || types[0]?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    refuse(response, 415, "unsupported_media_type");
    return null;
  }
  const raw = await readBodyWithLimit(request, WRITE.request.maxBodyBytes!, BODY_TIMEOUT_MS);
  if (!raw.ok) {
    refuse(response, raw.status, raw.reason);
    return null;
  }
  const json = parseJson(raw.bytes);
  if (!json.ok) {
    sendProblem(response, 400, "invalid_json");
    return null;
  }
  if (!Value.Check(WRITE.request.body!, json.value)) {
    sendProblem(response, 422, "invalid_input");
    return null;
  }
  const body = json.value as QuestionBody;
  if (!wellFormed(body.text)) {
    sendProblem(response, 422, "invalid_input");
    return null;
  }
  return body;
}

export function createTeacherDefenceQuestionsRoutes(questions: TeacherDefenceQuestions): Route[] {
  return [
    {
      contract: LIST,
      async handle(request, response, params) {
        const scope = sessionAndWork(request, response, params, false);
        if (scope === null) return;
        try {
          const answer = await questions.list(scope.token, scope.documentId);
          if (answer.status !== "ok") return refusalOf(response, answer.status);
          const body = {
            questions: answer.items.map((question) => ({
              id: question.questionId,
              text: question.body,
              anchor: question.anchor,
              createdAt: question.createdAt,
            })),
          };
          // A stored row the contract does not allow (an old anchor shape, too
          // many rows) is never sent half-checked.
          if (!Value.Check(LIST_BODY, body)) {
            return unavailable(response, LIST.id, new Error("invalid defence questions"));
          }
          return sendJson(response, 200, body);
        } catch (error) {
          return unavailable(response, LIST.id, error);
        }
      },
    },
    {
      contract: WRITE,
      async handle(request, response, params) {
        const scope = sessionAndWork(request, response, params, true);
        if (scope === null) return;
        const body = await readQuestion(request, response);
        if (body === null) return;
        try {
          const answer = await questions.create(
            scope.token,
            scope.documentId,
            body.text,
            body.anchor,
            body.requestKey?.toLowerCase(),
          );
          if (answer.status === "created") {
            return sendJson(response, 201, { id: answer.id, createdAt: answer.createdAt });
          }
          return refusalOf(response, answer.status);
        } catch (error) {
          return unavailable(response, WRITE.id, error);
        }
      },
    },
  ];
}

/** The routes over main's application withActor. */
export function createTeacherDefenceQuestionsRoutesFor(main: { withActor: WithActor }): Route[] {
  return createTeacherDefenceQuestionsRoutes(createTeacherDefenceQuestions(main.withActor));
}
