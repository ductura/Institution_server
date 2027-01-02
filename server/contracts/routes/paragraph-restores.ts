import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { Id } from "./comments.ts";
import { MUTATION_GUARD } from "./shared.ts";
import { RESTORE_MAX_FROM_REVISION, WorkId } from "./versions.ts";

// R-205 (docs/contracts/paragraph-restores-v1.md): the paragraphs a student put
// back from an earlier revision. work.restore.post records a whole version; one
// paragraph has routes of its own because both answers are read strictly.

const FromRevision = Type.Integer({ minimum: 1, maximum: RESTORE_MAX_FROM_REVISION });
const Revision = Type.Integer({ minimum: 2, maximum: Number.MAX_SAFE_INTEGER });
const PATH = {
  path: "/api/v1/works/{documentId}/paragraph-restores",
  inventory: "app/api/works/[documentId]/paragraph-restores/route.ts",
} as const;

export const workParagraphRestoresPost = defineRoute({
  id: "work.paragraph-restores.post",
  method: "POST",
  ...PATH,
  access: "student_owner",
  summary:
    "The student who owns the work records that revision put back the paragraph blockId as it stood in fromRevision. The server believes none of the three: it records only when the receipt of exactly that revision is signed, the paragraph stands in both revisions with the same content and the revision just before does not hold it at all. Answers 200 {outcome, revision} with recorded or already_recorded (the same record was there before), or 200 {outcome} with no_matching_revision, and then nothing is recorded: one of the conditions does not hold, a text is no longer kept, or the paragraph is already recorded from another revision. A revision that is not later than fromRevision and a body that is not exactly this are 422. Anyone but the owner of the work, an unknown and a malformed work get 404.",
  request: {
    params: closed({ documentId: WorkId }),
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: closed({ fromRevision: FromRevision, revision: Revision, blockId: Id }),
  },
  responses: [
    {
      status: 200,
      description: "whether the restored paragraph was recorded",
      body: Type.Union([
        closed({
          outcome: Type.Union([Type.Literal("recorded"), Type.Literal("already_recorded")]),
          revision: Revision,
        }),
        closed({ outcome: Type.Literal("no_matching_revision") }),
      ]),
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

export const workParagraphRestoresGet = defineRoute({
  id: "work.paragraph-restores.get",
  method: "GET",
  ...PATH,
  access: "owner_or_course_teacher",
  summary:
    "The paragraphs of a work that were put back from an earlier revision, for its replay: in the order of the record, the segment whose change put the paragraph back, the revision that segment saved, the paragraph and the earlier revision it came from. Only what the server checked and recorded (work.paragraph-restores.post); a paragraph without a record is not named, and that says nothing about it. No text. The same people and the same end at the submission as evidence.replay.post, the same answer for the student and the teacher, and the teacher's read is logged as the replay. Everyone else, an unknown and a malformed work get one 404.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description: "the restored paragraphs, possibly none",
      body: closed({
        restores: Type.Array(
          closed({
            segmentHash: Type.String({ pattern: "^[a-f0-9]{64}$" }),
            revision: Revision,
            blockId: Id,
            restoredFromRevision: FromRevision,
          }),
        ),
      }),
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const paragraphRestoresRoutes = [
  workParagraphRestoresPost,
  workParagraphRestoresGet,
] as const;
