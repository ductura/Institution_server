// ED-CIJELI-SRV-PRIVATNE-BILJESKE (Ductus#2063 c.7424165640; D-130): the HTTP
// edge of the mentor's own notes on a work, over the port of SRV-8B
// (server/database/teacher-notes). The edge only, as comments/: a live session
// cookie (401), the id of the path decoded once (one that is not an id is the
// same 404 as another's note, C-23), for a POST the media type, the bounded
// body and its shape, then the port. The RPCs decide who may: only a teacher
// of the work, and only their own notes; a refusal of the relation is 404, so
// a student or another teacher never learns that a note exists. The answer
// carries only the caller's notes and nothing of the work. A throw is 503 and
// reported.
//
// SRV-BILJESKE-RAD (Ductus#2074): a note also stands on a paragraph
// (paragraphId) or a comment thread of the work (threadId). The edge refuses a
// body with more than one place (422) before the port; whether the thread is
// one of this work the caller can see is the RPC's (422 for every other).
//
// R-3: or on one step of the replay (step.eventId), the fourth of the places.
// A note in the answer has step only when it stands on one.
import type { IncomingMessage, ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import { isWorkId, ROUTES, workIdFromPath } from "../../contracts/index.ts";
import { createTeacherNotes, type TeacherNotes, type WithActor } from "../../database/index.ts";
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
const NOTES_GET = find("work.teacher-notes.get");
const NOTES_POST = find("work.teacher-notes.post");
const NOTE_DELETE = find("teacher.note.delete");

const BODY_TIMEOUT_MS = 5_000;
const BIDI = /[‪-‮⁦-⁩]/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

type Status = "unauthenticated" | "not_found" | "invalid" | "unavailable";
type NoteBody = {
  text: string;
  anchor: Record<string, unknown> | null;
  paragraphId?: string | null;
  threadId?: string | null;
  step?: { eventId: string };
};

/** At most one of anchor, paragraphId, threadId and step; none is the work as a whole. */
const onePlace = (body: NoteBody) =>
  [body.anchor, body.paragraphId ?? null, body.threadId ?? null, body.step ?? null].filter(
    (v) => v !== null,
  ).length <= 1;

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

/** NFC, no control character but newline and tab, no bidi control: the server's side of a note text. */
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
async function readNote(
  request: IncomingMessage,
  response: ServerResponse,
): Promise<NoteBody | null> {
  const types = request.headersDistinct["content-type"];
  if (types?.length !== 1 || types[0]?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    refuse(response, 415, "unsupported_media_type");
    return null;
  }
  const raw = await readBodyWithLimit(request, NOTES_POST.request.maxBodyBytes!, BODY_TIMEOUT_MS);
  if (!raw.ok) {
    refuse(response, raw.status, raw.reason);
    return null;
  }
  const json = parseJson(raw.bytes);
  if (!json.ok) {
    sendProblem(response, 400, "invalid_json");
    return null;
  }
  if (!Value.Check(NOTES_POST.request.body!, json.value)) {
    sendProblem(response, 422, "invalid_input");
    return null;
  }
  const body = json.value as NoteBody;
  if (!wellFormed(body.text) || !onePlace(body)) {
    sendProblem(response, 422, "invalid_input");
    return null;
  }
  return body;
}

export function createTeacherNotesRoutes(notes: TeacherNotes): Route[] {
  return [
    {
      contract: NOTES_GET,
      async handle(request, response, params) {
        const scope = sessionAndWork(request, response, params, false);
        if (scope === null) return;
        try {
          const answer = await notes.listNotes(scope.token, scope.documentId);
          if (answer.status !== "ok") return refusalOf(response, answer.status);
          return sendJson(response, 200, {
            notes: answer.items.map((note) => ({
              id: note.noteId,
              text: note.body,
              anchor: note.anchor,
              paragraphId: note.paragraphId,
              threadId: note.threadId,
              ...(note.eventId === null ? {} : { step: { eventId: note.eventId } }),
              createdAt: note.createdAt,
            })),
          });
        } catch (error) {
          return unavailable(response, NOTES_GET.id, error);
        }
      },
    },
    {
      contract: NOTES_POST,
      async handle(request, response, params) {
        const scope = sessionAndWork(request, response, params, true);
        if (scope === null) return;
        const body = await readNote(request, response);
        if (body === null) return;
        try {
          const answer = await notes.createNote(
            scope.token,
            scope.documentId,
            body.text,
            body.anchor,
            {
              paragraphId: body.paragraphId ?? null,
              threadId: body.threadId ?? null,
              eventId: body.step?.eventId ?? null,
            },
          );
          if (answer.status === "created") {
            return sendJson(response, 201, { id: answer.id, createdAt: answer.createdAt });
          }
          return refusalOf(response, answer.status);
        } catch (error) {
          return unavailable(response, NOTES_POST.id, error);
        }
      },
    },
    {
      contract: NOTE_DELETE,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const noteId = workIdFromPath(params?.noteId ?? "");
        // A path that is no id is the same 404 as another's note or a missing one.
        if (noteId === null || !UUID.test(noteId)) return refuse(response, 404, "not_found");
        try {
          const answer = await notes.deleteNote(token, noteId);
          if (answer.status === "deleted") {
            response.writeHead(204, { "cache-control": "no-store" });
            response.end();
            return;
          }
          return refusalOf(response, answer.status);
        } catch (error) {
          return unavailable(response, NOTE_DELETE.id, error);
        }
      },
    },
  ];
}

/** The routes over main's application withActor. */
export function createTeacherNotesRoutesFor(main: { withActor: WithActor }): Route[] {
  return createTeacherNotesRoutes(createTeacherNotes(main.withActor));
}
