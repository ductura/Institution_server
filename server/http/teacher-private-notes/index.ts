import { Value } from "@sinclair/typebox/value";

import {
  isWorkId,
  teacherPrivateNotesGet,
  teacherPrivateNotesPut,
  workIdFromPath,
} from "../../contracts/index.ts";
import { createTeacherPrivateNotes, type WithActor } from "../../database/index.ts";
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

import { createTeacherTextNotesRoutesFor } from "./text-notes.ts";

// GET and PUT /api/v1/teacher/works/{documentId}/private-notes (SRV-PREDANO-1,
// Ductus#2071): the mentor's private notes beside a paragraph of a submitted
// work. The edge only: a live session cookie (401), the work id of the path
// decoded once (one that is not a work id is the same 404 as another's work,
// C-23), for a PUT the media type, the bounded body and its shape, then the
// port. The RPCs decide who may: only a teacher of the work, and only their
// own notes; a refusal of the relation is 404, so a student or another teacher
// never learns that a note exists. Nothing of the work is read or written.
const LIST = teacherPrivateNotesGet;
const SAVE = teacherPrivateNotesPut;
const LIST_BODY = LIST.responses.find((response) => response.status === 200)!.body!;
const SAVE_BODY = SAVE.responses.find((response) => response.status === 200)!.body!;

const JSON_MEDIA_TYPE = /^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/iu;
const BODY_TIMEOUT_MS = 5_000;
const BIDI = /[‪-‮⁦-⁩]/u;

/** NFC, no control character but newline and tab, no bidi control: the server's side of a note text. */
const wellFormed = (text: string) =>
  text === text.normalize("NFC") &&
  !/\p{Cc}/u.test(text.replace(/[\n\t]/gu, "")) &&
  !BIDI.test(text);

function unavailable(response: Parameters<typeof sendProblem>[0], id: string, error: unknown) {
  reportServerError("route", error, requestIdOf(response), id);
  sendProblem(response, 503, "unavailable");
}

function documentIdOf(params: Record<string, string> | undefined): string | null {
  const documentId = workIdFromPath(params?.documentId ?? "");
  return documentId !== null && isWorkId(documentId) ? documentId : null;
}

export function createTeacherPrivateNotesRoutesFor({
  withActor,
}: {
  withActor: WithActor;
}): Route[] {
  const notes = createTeacherPrivateNotes(withActor);
  return [
    {
      contract: LIST,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const documentId = documentIdOf(params);
        if (documentId === null) return sendProblem(response, 404, "not_found");
        const result = await notes.list(token, documentId);
        if (result.status !== "ok") {
          if (result.status === "unauthenticated")
            return sendProblem(response, 401, "unauthorized");
          if (result.status === "unavailable") {
            return unavailable(response, LIST.id, new Error("private notes unavailable"));
          }
          // A refusal of the relation and an invalid id read alike: no such work for the caller.
          return sendProblem(response, 404, "not_found");
        }
        const body = {
          notes: result.notes.map(({ paragraphId, text, updatedAt }) => ({
            paragraphId,
            text,
            updatedAt,
          })),
        };
        if (!Value.Check(LIST_BODY, body)) {
          return unavailable(response, LIST.id, new Error("invalid private notes"));
        }
        sendJson(response, 200, body);
      },
    },
    {
      contract: SAVE,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const types = request.headersDistinct["content-type"];
        if (types?.length !== 1 || !JSON_MEDIA_TYPE.test(types[0] ?? "")) {
          return refuse(response, 415, "unsupported_media_type");
        }
        const raw = await readBodyWithLimit(request, SAVE.request.maxBodyBytes!, BODY_TIMEOUT_MS);
        if (!raw.ok) return refuse(response, raw.status, raw.reason);
        const json = parseJson(raw.bytes);
        if (!json.ok) return sendProblem(response, 400, "invalid_json");
        const documentId = documentIdOf(params);
        if (documentId === null) return sendProblem(response, 404, "not_found");
        if (!Value.Check(SAVE.request.body!, json.value)) {
          return sendProblem(response, 422, "invalid_input");
        }
        const { paragraphId, text } = json.value as { paragraphId: string; text: string | null };
        if (text !== null && !wellFormed(text)) return sendProblem(response, 422, "invalid_input");
        const result = await notes.save(token, documentId, paragraphId, text);
        if (result.status !== "saved") {
          if (result.status === "unauthenticated")
            return sendProblem(response, 401, "unauthorized");
          if (result.status === "not_found") return sendProblem(response, 404, "not_found");
          if (result.status === "invalid") return sendProblem(response, 422, "invalid_input");
          return unavailable(response, SAVE.id, new Error("private note unavailable"));
        }
        const { paragraphId: saved, text: savedText, updatedAt } = result.note;
        const body = { paragraphId: saved, text: savedText, updatedAt };
        if (!Value.Check(SAVE_BODY, body)) {
          return unavailable(response, SAVE.id, new Error("invalid private note"));
        }
        sendJson(response, 200, body);
        void recordActivity(token, withActor).catch(() => undefined);
      },
    },
    // SRV-PREDANO-5: the notes beside a passage of a submitted revision.
    ...createTeacherTextNotesRoutesFor({ withActor }),
  ];
}
