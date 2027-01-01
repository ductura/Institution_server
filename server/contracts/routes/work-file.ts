import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error, problemFields } from "../schema/index.ts";

import { WorkId } from "./versions.ts";

// R-94: the map from a page of the submitted PDF to the origin of its passages
// may open only beside the file it belongs to. The client computes the SHA-256
// of the file in front of the reader and asks here; the file itself is never
// sent. The answer is the revision of the submission the file shows
// (app.submitted_file_revision, migration 20270101040000): a PDF the server
// issued from the live submission, or its canonical file. Any other file is
// 404. Only for a caller who may read the work it says so, with reason
// other_file; everyone else gets the 404 without a reason (C-23), as on
// teacher.work.submitted-version.get.

/** The reason of the 404 for a file that is not one of the submission of a readable work. */
const OTHER_FILE = "other_file";

export const workSubmittedFileGet = defineRoute({
  id: "work.submitted-file.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/submitted-files/{fileHash}",
  inventory: "app/api/works/[documentId]/submitted-files/[fileHash]/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "Whether a file is the submitted work, by its SHA-256: the revision of the live submission the file shows. Known are the PDFs the server issued from the submission and its canonical file. Any other file, a withdrawn submission, a work of someone else and an unknown or malformed work id all return 404. A malformed hash returns 422.",
  description:
    "The 404 carries reason other_file only when the caller may read the work and the file is not one of its live submission. For an unknown, malformed or unreadable work it has no reason, so it does not say whether the work exists. A PDF issued before this route existed is not known.",
  request: {
    params: closed({
      documentId: WorkId,
      fileHash: Type.String({
        pattern: "^[0-9a-f]{64}(?![\\s\\S])",
        description: "The SHA-256 of the bytes of the file, computed by the client.",
      }),
    }),
  },
  responses: [
    {
      status: 200,
      description: "the file shows the submitted work",
      body: closed({
        revision: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
      }),
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(
      404,
      "not_found",
      closed({
        error: Type.Literal("not_found"),
        ...problemFields("not_found", 404),
        reason: Type.Optional(
          Type.Literal(OTHER_FILE, {
            description:
              "Only for a caller who may read the work: the file is not one of its live submission. Absent for a work that is not there or not the caller's.",
          }),
        ),
      }),
    ),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const workFileRoutes = [workSubmittedFileGet] as const;
