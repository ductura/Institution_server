import type { IncomingMessage, ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import {
  CONSULTATION_MINUTES_FORMAT,
  isWorkId,
  ROUTES,
  workIdFromPath,
} from "../../contracts/index.ts";
import {
  createConsultationMinutes,
  type ConsultationMinutes,
  type WithActor,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie, recordActivity } from "../../session/index.ts";

import {
  refuse,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type Route,
} from "../index.ts";

// SRV-PREDANO-8 (LAB-EDITOR c.7667436658 item 4, NAST-1; Ductus#2074): the teacher's
// confirmation of a consultation record and the download of the confirmed minutes.
//   POST .../consultation-records/{recordId}/confirmation   (no body; 201)
//   GET  .../consultation-record-confirmations
//   GET  .../consultation-records/{recordId}/minutes        (a JSON file)
// The edge only: a live session cookie (401), a path id decoded once and a lowercase
// record uuid (an id that is not one is the same 404 as another's work, C-23), then
// the database decides the relation (the teacher of the work alone) and whether the
// record is confirmed. Every body is checked against its contract before it is sent,
// so a row of the database that does not fit never leaves (503).
const find = (id: string) => ROUTES.find((route) => route.id === id)!;
const CONFIRM = find("teacher.consultation-record-confirmation.post");
const LIST = find("teacher.consultation-record-confirmations.get");
const EXPORT = find("teacher.consultation-minutes-export.get");
const bodyOf = (route: typeof LIST, status: number) =>
  route.responses.find((response) => response.status === status)!.body!;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

type Refused = {
  readonly status: "unauthenticated" | "not_found" | "conflict" | "invalid_input" | "unavailable";
};

function unavailable(response: ServerResponse, id: string, error: unknown): void {
  reportServerError("route", error, requestIdOf(response), id);
  sendProblem(response, 503, "unavailable");
}

function refusalOf(response: ServerResponse, id: string, result: Refused): void {
  if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
  if (result.status === "not_found") return sendProblem(response, 404, "not_found");
  if (result.status === "conflict") return sendProblem(response, 409, "conflict");
  if (result.status === "invalid_input") return sendProblem(response, 422, "invalid_input");
  unavailable(response, id, new Error("consultation minutes unavailable"));
}

/** The token, the work and (when asked) the record of the request, or null once the answer has been sent. */
function scopeOf(
  request: IncomingMessage,
  response: ServerResponse,
  params: Record<string, string> | undefined,
  options: { mutation: boolean; record: boolean },
): { token: string; documentId: string; recordId: string } | null {
  const answer = options.mutation ? refuse : sendProblem;
  const token = liveSessionTokenFromCookie(request.headers.cookie);
  if (token === undefined) {
    answer(response, 401, "unauthorized");
    return null;
  }
  const documentId = workIdFromPath(params?.documentId ?? "");
  const recordId = params?.recordId ?? "";
  if (documentId === null || !isWorkId(documentId) || (options.record && !UUID.test(recordId))) {
    answer(response, 404, "not_found");
    return null;
  }
  return { token, documentId, recordId };
}

/** The route table over a minutes port. */
export function createTeacherConsultationMinutesRoutes(
  minutes: ConsultationMinutes,
  withActor: WithActor,
): Route[] {
  return [
    {
      contract: CONFIRM,
      async handle(request, response, params) {
        const scope = scopeOf(request, response, params, { mutation: true, record: true });
        if (scope === null) return;
        try {
          // No body: the layers bound and refuse what is sent.
          const result = await minutes.confirm(scope.token, scope.documentId, scope.recordId);
          if (result.status !== "ok") return refusalOf(response, CONFIRM.id, result);
          const body = {
            confirmedAt: result.confirmedAt,
            additionCount: result.additionCount,
            taskCount: result.taskCount,
          };
          if (!Value.Check(bodyOf(CONFIRM, 201), body)) {
            return unavailable(response, CONFIRM.id, new Error("invalid confirmation"));
          }
          sendJson(response, 201, body);
          void recordActivity(scope.token, withActor).catch(() => undefined);
        } catch (error) {
          unavailable(response, CONFIRM.id, error);
        }
      },
    },
    {
      contract: LIST,
      async handle(request, response, params) {
        const scope = scopeOf(request, response, params, { mutation: false, record: false });
        if (scope === null) return;
        try {
          const result = await minutes.listConfirmations(scope.token, scope.documentId);
          if (result.status !== "ok") return refusalOf(response, LIST.id, result);
          const body = {
            confirmations: result.confirmations.map((c) => ({
              recordId: c.recordId,
              confirmedAt: c.confirmedAt,
              additionCount: c.additionCount,
              taskCount: c.taskCount,
            })),
          };
          if (!Value.Check(bodyOf(LIST, 200), body)) {
            return unavailable(response, LIST.id, new Error("invalid confirmations"));
          }
          sendJson(response, 200, body);
        } catch (error) {
          unavailable(response, LIST.id, error);
        }
      },
    },
    {
      contract: EXPORT,
      async handle(request, response, params) {
        const scope = scopeOf(request, response, params, { mutation: false, record: true });
        if (scope === null) return;
        try {
          const result = await minutes.minutes(scope.token, scope.documentId, scope.recordId);
          if (result.status !== "ok") return refusalOf(response, EXPORT.id, result);
          const { copy, answer } = result;
          // Only the fields of the file, built one by one: never an author or a name.
          const body = {
            format: CONSULTATION_MINUTES_FORMAT,
            work: scope.documentId,
            recordId: scope.recordId,
            heldOn: copy.heldOn,
            heldAt: copy.heldAt,
            revision: copy.revision,
            topic: copy.topic,
            agreement: copy.agreement,
            additions: copy.additions.map((a) => ({ text: a.text, createdAt: a.createdAt })),
            tasks: copy.tasks.map((t) => ({ text: t.text, kind: t.kind, dueOn: t.dueOn })),
            teacherConfirmedAt: result.confirmedAt,
            studentAnswer:
              answer === null
                ? null
                : {
                    state: answer.state,
                    objection: answer.objection,
                    answeredAt: answer.answeredAt,
                  },
          };
          // The file name carries only the day, checked by the schema before it is used.
          if (!Value.Check(bodyOf(EXPORT, 200), body)) {
            return unavailable(response, EXPORT.id, new Error("invalid consultation minutes"));
          }
          sendJson(response, 200, body, {
            "content-disposition": `attachment; filename="zapisnik-konzultacija-${body.heldOn}.json"`,
          });
        } catch (error) {
          unavailable(response, EXPORT.id, error);
        }
      },
    },
  ];
}

/** The routes over main's application withActor. */
export function createTeacherConsultationMinutesRoutesFor({
  withActor,
}: {
  withActor: WithActor;
}): Route[] {
  return createTeacherConsultationMinutesRoutes(createConsultationMinutes(withActor), withActor);
}
