import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { WorkId } from "./versions.ts";

// ED-NOV-05-SRV: the places where a student's work repeats their own earlier
// submitted work, for a notice the student alone sees (EDITOR.md, section on what
// the editor adds, row 32: no grade of similarity, only the author sees it). The
// answer holds places and nothing that counts or grades them, and no route gives
// it to a teacher. It is apart from work.similarity.*, which compares a work with
// others. Database: app.read_own_reuse_sources (20261231100000).

/** The fewest words in a row that make a place. */
export const OWN_REUSE_MIN_WORDS = 12;
/** The most words of one text; a longer one is refused whole. */
export const OWN_REUSE_MAX_WORDS = 100_000;
/** The most places of one answer; `more` says that there are others. */
export const OWN_REUSE_MAX_PLACES = 200;
/** The most comparisons of one person in a window, and at the same time. */
export const OWN_REUSE_PER_WINDOW = 30;
export const OWN_REUSE_WINDOW_MINUTES = 10;
export const OWN_REUSE_AT_ONCE = 1;

const Offset = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const Span = closed({
  /** The position of the block in the text, from 0, as in the blocks of work.compare.get. */
  block: Offset,
  /** Where the place starts and ends in the text of that block, in UTF-16 units. */
  start: Offset,
  end: Offset,
  /** The id of the node the block is; missing when the node has none. */
  blockId: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
});

export const studentWorkOwnReuseGet = defineRoute({
  id: "student.work-own-reuse.get",
  method: "GET",
  path: "/api/v1/student/works/{documentId}/own-reuse/{earlierDocumentId}",
  inventory: "app/api/student/works/[documentId]/own-reuse/[earlierDocumentId]/route.ts",
  access: "student_owner",
  summary: `The places where the caller's work repeats one own work the caller submitted earlier: runs of at least ${OWN_REUSE_MIN_WORDS} same words within one block of each text, in the order of the current work, at most ${OWN_REUSE_MAX_PLACES} of them, more when there are others. The answer holds no share, number or grade of the match. Both texts are rebuilt by the server from the verified records: each as submitted, or the last recorded change when the current work is not submitted. The earlier works are those of student.archive.get with a submission that stands, and submitted before the current work when that one is submitted too. Only the student both works belong to reads it; a teacher, another student, a work a team writes and an unknown work get the same 404. A work of slides or a spreadsheet is 422 invalid_input, a text over ${OWN_REUSE_MAX_WORDS} words 422 too_large. One person may ask ${OWN_REUSE_PER_WINDOW} times in ${OWN_REUSE_WINDOW_MINUTES} minutes and once at a time (429 with Retry-After); a busy server is 503 with Retry-After. Nothing is stored and no one else is told.`,
  request: {
    params: closed({ documentId: WorkId, earlierDocumentId: WorkId }),
  },
  responses: [
    {
      status: 200,
      description: "the places, possibly none",
      headers: ["cache-control"],
      body: closed({
        places: Type.Array(
          closed({
            current: Span,
            earlier: Span,
            /** The words as the current work has them. */
            text: Type.String({ minLength: 1 }),
          }),
          { maxItems: OWN_REUSE_MAX_PLACES },
        ),
        more: Type.Boolean(),
      }),
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(422, "invalid_input"),
    error(422, "too_large"),
    error(429, "too_many_attempts"),
    error(503, "unavailable"),
  ],
});

export const ownReuseRoutes = [studentWorkOwnReuseGet] as const;
