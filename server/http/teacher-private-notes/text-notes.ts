import { Value } from "@sinclair/typebox/value";

import {
  isWorkId,
  studentTextNotesGet,
  teacherTextNoteDelete,
  teacherTextNotePatch,
  teacherTextNotesGet,
  teacherTextNotesPost,
  workIdFromPath,
} from "../../contracts/index.ts";
import {
  createTeacherSubmittedVersion,
  createTeacherTextNotes,
  type WithActor,
} from "../../database/index.ts";
import { verifyWorkSnapshot } from "../../evidence/index.ts";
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

// SRV-PREDANO-5 (Ductus#2071, LAB-EDITOR c.7667436658), beside the private
// notes of SRV-PREDANO-1: notes beside a passage of a submitted revision.
//
//   GET    /api/v1/teacher/works/{documentId}/revisions/{revision}/text-notes
//   POST   /api/v1/teacher/works/{documentId}/revisions/{revision}/text-notes
//   PATCH  /api/v1/teacher/works/{documentId}/text-notes/{noteId}
//   DELETE /api/v1/teacher/works/{documentId}/text-notes/{noteId}
//   GET    /api/v1/student/works/{documentId}/revisions/{revision}/text-notes
//
// The edge only: a live session cookie (401), the path ids decoded once (one
// that is not an id is the same 404 as another's, C-23), a revision number
// (422), the media type, the bounded body and its shape, then the port; the
// RPCs decide who may. A new note's quote is checked here against the text of
// the submitted revision, read through the port of
// teacher.work.submitted-version.get (which decides that the caller teaches
// the course and that the revision is the live submission, and writes its
// access-log row): the quote must be exactly the characters startHint to
// endHint of its paragraph, in UTF-16 units as a text anchor counts them.
// The student's read is filtered by the database and checked again here: a
// personal note or a draft is never sent.

const JSON_MEDIA_TYPE = /^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/iu;
const BODY_TIMEOUT_MS = 5_000;
const BIDI = /[‪-‮⁦-⁩]/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

const bodyOf = (
  contract: { responses: readonly { status: number; body?: unknown }[] },
  status: number,
) =>
  contract.responses.find((response) => response.status === status)!.body as Parameters<
    typeof Value.Check
  >[0];
const LIST_BODY = bodyOf(teacherTextNotesGet, 200);
const NOTE_BODY = bodyOf(teacherTextNotesPost, 201);
const STUDENT_BODY = bodyOf(studentTextNotesGet, 200);

/** NFC, no control character but newline and tab, no bidi control: the server's side of a text. */
const wellFormed = (text: string) =>
  text === text.normalize("NFC") &&
  !/\p{Cc}/u.test(text.replace(/[\n\t]/gu, "")) &&
  !BIDI.test(text);

type Anchor = {
  nodeId: string;
  quote: string;
  prefix: string;
  suffix: string;
  startHint: number;
  endHint: number;
};

/** The plain text of the block with this id, wherever it stands; null when there is none. */
function blockTextOf(node: unknown, nodeId: string): string | null {
  if (Array.isArray(node)) {
    for (const each of node) {
      const found = blockTextOf(each, nodeId);
      if (found !== null) return found;
    }
    return null;
  }
  if (node === null || typeof node !== "object") return null;
  const record = node as Record<string, unknown>;
  if (
    typeof record.id === "string" &&
    record.id.toLowerCase() === nodeId &&
    Array.isArray(record.children)
  ) {
    // An inline atom (citation, footnote mark) is no character of the text.
    return record.children
      .map((child) =>
        child !== null &&
        typeof child === "object" &&
        (child as Record<string, unknown>).type === "text" &&
        typeof (child as Record<string, unknown>).text === "string"
          ? ((child as Record<string, unknown>).text as string)
          : "",
      )
      .join("");
  }
  return blockTextOf(record.nodes ?? record.children ?? null, nodeId);
}

/**
 * Is the anchor's quote exactly the characters startHint..endHint of its
 * paragraph in this canonical document? Its prefix and suffix, when given,
 * must stand right before and after it. A paragraph that is not there, a range
 * outside it and any other text are false.
 */
export function quoteIsOnRange(documentJson: string, anchor: Anchor): boolean {
  let document: unknown;
  try {
    document = JSON.parse(documentJson);
  } catch {
    return false;
  }
  const text = blockTextOf(document, anchor.nodeId.toLowerCase());
  const { quote, prefix, suffix, startHint, endHint } = anchor;
  if (text === null || endHint <= startHint || endHint > text.length) return false;
  if (endHint - startHint !== quote.length || text.slice(startHint, endHint) !== quote)
    return false;
  return (
    text.slice(Math.max(0, startHint - prefix.length), startHint) === prefix &&
    text.slice(endHint, endHint + suffix.length) === suffix
  );
}

function revisionOf(value: string): number | null {
  if (!/^[1-9][0-9]{0,15}(?![\s\S])/u.test(value)) return null;
  const revision = Number(value);
  return Number.isSafeInteger(revision) ? revision : null;
}

function documentIdOf(params: Record<string, string> | undefined): string | null {
  const documentId = workIdFromPath(params?.documentId ?? "");
  return documentId !== null && isWorkId(documentId) ? documentId : null;
}

function noteIdOf(params: Record<string, string> | undefined): string | null {
  const noteId = workIdFromPath(params?.noteId ?? "");
  return noteId !== null && UUID.test(noteId) ? noteId.toLowerCase() : null;
}

function unavailable(response: Parameters<typeof sendProblem>[0], id: string, error: unknown) {
  reportServerError("route", error, requestIdOf(response), id);
  sendProblem(response, 503, "unavailable");
}

type Response = Parameters<typeof sendProblem>[0];

/** The closed refusals of the port, as the contract answers them. */
function refusalOf(response: Response, id: string, status: string) {
  if (status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
  if (status === "not_found") return sendProblem(response, 404, "not_found");
  if (status === "invalid") return sendProblem(response, 422, "invalid_input");
  if (status === "conflict") return sendProblem(response, 409, "conflict");
  return unavailable(response, id, new Error("text notes unavailable"));
}

/** The JSON body of a write, or null once the answer is sent. */
async function readJson(
  request: Parameters<Route["handle"]>[0],
  response: Response,
  maxBytes: number,
): Promise<{ value: unknown } | null> {
  const types = request.headersDistinct["content-type"];
  if (types?.length !== 1 || !JSON_MEDIA_TYPE.test(types[0] ?? "")) {
    refuse(response, 415, "unsupported_media_type");
    return null;
  }
  const raw = await readBodyWithLimit(request, maxBytes, BODY_TIMEOUT_MS);
  if (!raw.ok) {
    refuse(response, raw.status, raw.reason);
    return null;
  }
  const json = parseJson(raw.bytes);
  if (!json.ok) {
    sendProblem(response, 400, "invalid_json");
    return null;
  }
  return { value: json.value };
}

export function createTeacherTextNotesRoutesFor({ withActor }: { withActor: WithActor }): Route[] {
  const notes = createTeacherTextNotes(withActor);
  const versions = createTeacherSubmittedVersion(withActor);
  return [
    {
      contract: teacherTextNotesGet,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const documentId = documentIdOf(params);
        if (documentId === null) return sendProblem(response, 404, "not_found");
        const revision = revisionOf(params?.revision ?? "");
        if (revision === null) return sendProblem(response, 422, "invalid_input");
        const result = await notes.list(token, documentId, revision);
        if (result.status !== "ok")
          return refusalOf(response, teacherTextNotesGet.id, result.status);
        const body = { notes: result.notes };
        if (!Value.Check(LIST_BODY, body)) {
          return unavailable(response, teacherTextNotesGet.id, new Error("invalid text notes"));
        }
        sendJson(response, 200, body);
      },
    },
    {
      contract: teacherTextNotesPost,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const json = await readJson(request, response, teacherTextNotesPost.request.maxBodyBytes!);
        if (json === null) return;
        const documentId = documentIdOf(params);
        if (documentId === null) return sendProblem(response, 404, "not_found");
        const revision = revisionOf(params?.revision ?? "");
        if (revision === null) return sendProblem(response, 422, "invalid_input");
        if (!Value.Check(teacherTextNotesPost.request.body!, json.value)) {
          return sendProblem(response, 422, "invalid_input");
        }
        const input = json.value as {
          kind: "personal" | "must" | "sugg" | "praise";
          state: "draft" | "confirmed";
          anchor: Anchor;
          text: string;
        };
        const { anchor } = input;
        if (
          !wellFormed(input.text) ||
          ![anchor.quote, anchor.prefix, anchor.suffix].every(wellFormed) ||
          anchor.endHint <= anchor.startHint
        ) {
          return sendProblem(response, 422, "invalid_input");
        }
        // The relation and the revision first: one who may not read the text learns nothing of it.
        const version = await versions.get(token, documentId, revision);
        if (version.status !== "ok") {
          return refusalOf(response, teacherTextNotesPost.id, version.status);
        }
        const checked = await verifyWorkSnapshot(Buffer.from(version.body, "utf8"));
        if (!checked.ok || checked.sha256 !== version.hash) {
          return unavailable(
            response,
            teacherTextNotesPost.id,
            new Error("submitted text unverified"),
          );
        }
        // Slides and a spreadsheet have no text to put a note beside: final, not a fault.
        if (checked.kind !== "text") return sendProblem(response, 422, "invalid_input");
        if (!quoteIsOnRange(checked.text, anchor)) {
          return sendProblem(response, 422, "invalid_input");
        }
        const anchorOut = {
          nodeId: anchor.nodeId.toLowerCase(),
          quote: anchor.quote,
          prefix: anchor.prefix,
          suffix: anchor.suffix,
          startHint: anchor.startHint,
          endHint: anchor.endHint,
        };
        const result = await notes.create(token, documentId, revision, {
          kind: input.kind,
          state: input.state,
          anchor: anchorOut,
          text: input.text,
        });
        if (result.status !== "created") {
          return refusalOf(response, teacherTextNotesPost.id, result.status);
        }
        if (!Value.Check(NOTE_BODY, result.note)) {
          return unavailable(response, teacherTextNotesPost.id, new Error("invalid text note"));
        }
        sendJson(response, 201, result.note);
        void recordActivity(token, withActor).catch(() => undefined);
      },
    },
    {
      contract: teacherTextNotePatch,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const json = await readJson(request, response, teacherTextNotePatch.request.maxBodyBytes!);
        if (json === null) return;
        const documentId = documentIdOf(params);
        const noteId = noteIdOf(params);
        if (documentId === null || noteId === null) return sendProblem(response, 404, "not_found");
        if (!Value.Check(teacherTextNotePatch.request.body!, json.value)) {
          return sendProblem(response, 422, "invalid_input");
        }
        const change = json.value as {
          rev: number;
          kind?: "personal" | "must" | "sugg" | "praise";
          state?: "draft" | "confirmed";
          text?: string;
        };
        if (change.text !== undefined && !wellFormed(change.text)) {
          return sendProblem(response, 422, "invalid_input");
        }
        const result = await notes.update(token, documentId, noteId, {
          rev: change.rev,
          kind: change.kind ?? null,
          state: change.state ?? null,
          text: change.text ?? null,
        });
        if (result.status !== "updated") {
          return refusalOf(response, teacherTextNotePatch.id, result.status);
        }
        if (!Value.Check(NOTE_BODY, result.note)) {
          return unavailable(response, teacherTextNotePatch.id, new Error("invalid text note"));
        }
        sendJson(response, 200, result.note);
        void recordActivity(token, withActor).catch(() => undefined);
      },
    },
    {
      contract: teacherTextNoteDelete,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const documentId = documentIdOf(params);
        const noteId = noteIdOf(params);
        if (documentId === null || noteId === null) return refuse(response, 404, "not_found");
        const result = await notes.remove(token, documentId, noteId);
        if (result.status !== "removed") {
          return refusalOf(response, teacherTextNoteDelete.id, result.status);
        }
        response.writeHead(204, { "cache-control": "no-store" });
        response.end();
        void recordActivity(token, withActor).catch(() => undefined);
      },
    },
    {
      contract: studentTextNotesGet,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const documentId = documentIdOf(params);
        if (documentId === null) return sendProblem(response, 404, "not_found");
        const revision = revisionOf(params?.revision ?? "");
        if (revision === null) return sendProblem(response, 422, "invalid_input");
        const result = await notes.listForStudent(token, documentId, revision);
        if (result.status !== "ok")
          return refusalOf(response, studentTextNotesGet.id, result.status);
        // Only what the student may read, field by field: never a state, an author or a personal note.
        const body = {
          notes: result.notes.map(({ id, kind, anchor, text, updatedAt }) => ({
            id,
            kind,
            anchor,
            text,
            updatedAt,
          })),
        };
        if (!Value.Check(STUDENT_BODY, body)) {
          return unavailable(
            response,
            studentTextNotesGet.id,
            new Error("invalid student text notes"),
          );
        }
        sendJson(response, 200, body);
      },
    },
  ];
}
