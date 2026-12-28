import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";
import { CODE_POINT } from "./teacher.ts";
import { WorkId } from "./versions.ts";

// ED-POB-54-SRV (docs/contracts/version-note-v1.md): the student's short
// plain-text note on a named version of her work. It is about the work and
// never part of it: no evidence, submission, summary or export of the work carries it, and
// no teacher reads it, so it is on routes of its own and not on
// work.versions.get, which the teacher reads too.

/** The longest note in code points, as the table's check. */
export const VERSION_NOTE_MAX = 500;
/** The most notes in one page (VERSION_NOTES_PAGE_SIZE of the database port). */
const PAGE_SIZE = 200;

const Revision = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
const RevisionText = Type.String({ pattern: "^[1-9][0-9]{0,15}(?![\\s\\S])" });
// The rule of a version's name, longer and with line feeds inside. NFC is the server's to check.
const Note = Type.String({
  pattern: `^(?!\\s)(?:${CODE_POINT}|[^\\u0000-\\u0009\\u000b-\\u001f\\u007f-\\u009f\\u202a-\\u202e\\u2066-\\u2069\\uD800-\\uDFFF]){1,${VERSION_NOTE_MAX}}(?<!\\s)(?![\\s\\S])`,
});

export const workVersionNotesGet = defineRoute({
  id: "work.version-notes.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/version-notes",
  inventory: "app/api/works/[documentId]/version-notes/route.ts",
  access: "student_owner",
  summary:
    "The student's own notes on the named versions of her work, newest first, at most 200 in one answer; nextBeforeRevision asks for the page below it and is null on the last one. Only a version whose name work.versions.get shows today shows its note. In a team's shared document every current member reads the notes. A teacher, a mentor, everyone else, an unknown and a malformed work get one 404. A malformed beforeRevision is 422.",
  request: {
    params: closed({ documentId: WorkId }),
    query: closed({ beforeRevision: Type.Optional(RevisionText) }),
  },
  responses: [
    {
      status: 200,
      description: "one page of notes, possibly empty",
      body: closed({
        notes: Type.Array(closed({ revision: Revision, note: Note }), { maxItems: PAGE_SIZE }),
        nextBeforeRevision: Type.Union([
          Type.Integer({ minimum: 2, maximum: Number.MAX_SAFE_INTEGER }),
          Type.Null(),
        ]),
      }),
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const workVersionNotePut = defineRoute({
  id: "work.version-note.put",
  method: "PUT",
  path: "/api/v1/works/{documentId}/checkpoints/{revision}/note",
  inventory: "app/api/works/[documentId]/checkpoints/[revision]/note/route.ts",
  access: "student_owner",
  summary:
    "The student who owns the work writes, changes or deletes her note on one named version: the body is exactly {note}, 1 to 500 code points of plain text, NFC, line feeds allowed inside, without another control character, a bidi control or a space at either end, or null to delete the note. The last write stays. Answers 200 {revision, note}, the note as it is kept now. Also after the work is submitted, for the versions work.versions.get shows. The work, its evidence and its submission are unchanged. Deleting asks for no name, so a note on a version after the submitted one can be deleted too. Writing on a version without a name, anyone but the owner, an unknown and a malformed work get one 404. A malformed revision or body is 422.",
  request: {
    params: closed({ documentId: WorkId, revision: RevisionText }),
    contentType: "application/json",
    // 500 code points outside the basic plane, each written as two JSON escapes.
    maxBodyBytes: 8_192,
    body: closed({ note: Type.Union([Note, Type.Null()]) }),
  },
  responses: [
    {
      status: 200,
      description:
        "the note as it is kept now; also the answer to who wrote the note, has left the team or the course and deletes it (that note only, and only when it is deleted now: everything else, a repeated request included, is the 404)",
      body: closed({ revision: Revision, note: Type.Union([Note, Type.Null()]) }),
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const versionNotesRoutes = [workVersionNotesGet, workVersionNotePut] as const;
