// STUDIO-15-SRV (Ductus#2074, "Ductura Studio 60" functions 55-57): the HTTP
// edge of the live defence of a work, over the port of server/database/
// work-defence. The edge only, as teacher-defence-questions/: a live session
// cookie (401), the id of the path decoded once (one that is not an id is the
// same 404 as another's work, C-23), for a POST the media type, the bounded
// body, its shape and the text rule, then the port. The RPCs decide who may
// and whose turn it is: a teacher of the work asks and closes, its student
// answers; a refusal of the relation is 404, a step out of turn or from a
// stale tab is 409 and changes nothing. The read groups the steps by round and
// names each round's state from its last step. A throw is 503 and reported.
import type { IncomingMessage, ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import {
  isWorkId,
  studentDefencePost,
  teacherDefencePost,
  workDefenceGet,
  workIdFromPath,
} from "../../contracts/index.ts";
import {
  createWorkDefence,
  type DefenceAct,
  type DefenceEvent,
  type WithActor,
  type WorkDefence,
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

const READ_BODY = workDefenceGet.responses.find((response) => response.status === 200)!.body!;
const BODY_TIMEOUT_MS = 5_000;
const BIDI = /[‪-‮⁦-⁩]/u;

type Status = "unauthenticated" | "not_found" | "conflict" | "invalid" | "unavailable";
type Anchor = Record<string, unknown>;
type TeacherBody = { expectedSubmissionId?: string | null } & (
  | { action: "open"; round: number; after: number; question: string; claim: Anchor }
  | {
      action: "follow_up" | "counter";
      round: number;
      after: number;
      question: string;
      feedback: string | null;
    }
  | { action: "conclude" | "stop"; round: number; after: number; feedback: string | null }
);
type StudentBody = { round: number; after: number; argument: string; evidence: Anchor };

/** Answers a closed refusal of the port with its status and problem code. */
function refusalOf(response: ServerResponse, status: Status): void {
  if (status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
  if (status === "not_found") return sendProblem(response, 404, "not_found");
  if (status === "conflict") return sendProblem(response, 409, "conflict");
  if (status === "invalid") return sendProblem(response, 422, "invalid_input");
  return sendProblem(response, 503, "unavailable");
}

function unavailable(response: ServerResponse, route: string, error: unknown): void {
  reportServerError("route", error, requestIdOf(response), route);
  sendProblem(response, 503, "unavailable");
}

/** NFC, no control character but newline and tab, no bidi control: the server's side of a text. */
const wellFormed = (text: string | null) =>
  text === null ||
  (text === text.normalize("NFC") &&
    !/\p{Cc}/u.test(text.replace(/[\n\t]/gu, "")) &&
    !BIDI.test(text));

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

/** The body of a POST checked against its contract, or the answer sent and null. */
async function readBody(
  request: IncomingMessage,
  response: ServerResponse,
  contract: typeof teacherDefencePost | typeof studentDefencePost,
): Promise<unknown> {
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
  return json.value;
}

function teacherAct(body: TeacherBody): DefenceAct {
  const seen = { round: body.round, after: body.after };
  if (body.action === "open") {
    return { ...seen, kind: "open", body: body.question, anchor: body.claim, feedback: null };
  }
  if (body.action === "follow_up" || body.action === "counter") {
    return {
      ...seen,
      kind: body.action,
      body: body.question,
      anchor: null,
      feedback: body.feedback,
    };
  }
  return { ...seen, kind: body.action, body: null, anchor: null, feedback: body.feedback };
}

/** The steps of the port as the contract's rounds, oldest first. */
export function roundsOf(events: readonly DefenceEvent[]) {
  const rounds: { round: number; state: string; steps: object[] }[] = [];
  for (const event of events) {
    let round = rounds.at(-1);
    if (round?.round !== event.round) {
      round = { round: event.round, state: "open", steps: [] };
      rounds.push(round);
    }
    round.steps.push({
      step: event.step,
      kind: event.kind,
      text: event.body,
      anchor: event.anchor,
      feedback: event.feedback,
      own: event.own,
    });
    round.state =
      event.kind === "conclude" ? "concluded" : event.kind === "stop" ? "stopped" : "open";
  }
  return { revision: events.length, rounds };
}

export function createWorkDefenceRoutes(defence: WorkDefence): Route[] {
  async function write(
    response: ServerResponse,
    route: string,
    scope: { token: string; documentId: string },
    act: DefenceAct,
    expectedSubmissionId?: string | null,
  ) {
    if (!wellFormed(act.body) || !wellFormed(act.feedback)) {
      return sendProblem(response, 422, "invalid_input");
    }
    try {
      // ARH-C1: the port gets a shown submission only when the request names one (null: none).
      const shown = expectedSubmissionId === undefined ? [] : [expectedSubmissionId];
      const answer = await defence.act(scope.token, scope.documentId, act, ...shown);
      if (answer.status !== "written") return refusalOf(response, answer.status);
      return sendJson(response, 201, {
        round: answer.round,
        step: answer.step,
        revision: answer.revision,
      });
    } catch (error) {
      return unavailable(response, route, error);
    }
  }

  return [
    {
      contract: workDefenceGet,
      async handle(request, response, params) {
        const scope = sessionAndWork(request, response, params, false);
        if (scope === null) return;
        try {
          const answer = await defence.read(scope.token, scope.documentId);
          if (answer.status !== "ok") return refusalOf(response, answer.status);
          const body = roundsOf(answer.events);
          // A stored row the contract does not allow is never sent half-checked.
          if (!Value.Check(READ_BODY, body)) {
            return unavailable(response, workDefenceGet.id, new Error("invalid defence"));
          }
          return sendJson(response, 200, body);
        } catch (error) {
          return unavailable(response, workDefenceGet.id, error);
        }
      },
    },
    {
      contract: teacherDefencePost,
      async handle(request, response, params) {
        const scope = sessionAndWork(request, response, params, true);
        if (scope === null) return;
        const body = (await readBody(request, response, teacherDefencePost)) as TeacherBody | null;
        if (body === null) return;
        return write(
          response,
          teacherDefencePost.id,
          scope,
          teacherAct(body),
          body.expectedSubmissionId,
        );
      },
    },
    {
      contract: studentDefencePost,
      async handle(request, response, params) {
        const scope = sessionAndWork(request, response, params, true);
        if (scope === null) return;
        const body = (await readBody(request, response, studentDefencePost)) as StudentBody | null;
        if (body === null) return;
        return write(response, studentDefencePost.id, scope, {
          round: body.round,
          after: body.after,
          kind: "reply",
          body: body.argument,
          anchor: body.evidence,
          feedback: null,
        });
      },
    },
  ];
}

/** The routes over main's application withActor. */
export function createWorkDefenceRoutesFor(main: { withActor: WithActor }): Route[] {
  return createWorkDefenceRoutes(createWorkDefence(main.withActor));
}
