import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";
import { WorkId } from "./versions.ts";

// OC-60 (docs/contracts/change-criteria-v1.md): while comparing two versions of a work the
// teacher links a changed block to one criterion of the assignment's rubric. Only she links; the
// server never proposes or derives a criterion. A link is her own aid like those of
// work-rubric-aid.ts: no student route, export of the work or submission carries it, and no
// number, sum or grade comes from it.

/** The most links of one teacher for one pair of versions. */
export const CHANGE_CRITERIA_MAX = 1000;

const Revision = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
const RevisionText = Type.String({ pattern: "^[1-9][0-9]{0,15}(?![\\s\\S])" });
const CriterionId = Type.String({ pattern: "^[a-z0-9][a-z0-9_-]{0,31}(?![\\s\\S])" });
/** The block id the editor gives a passage. */
const BlockId = Type.String({ pattern: "^[A-Za-z0-9_.:-]{1,128}(?![\\s\\S])" });
/** The rubric version in force; 0 while the teacher set no rubric. */
const RubricVersion = Type.Integer({ minimum: 0, maximum: 2_147_483_647 });

const path = "/api/v1/teacher/works/{documentId}/change-criteria";
const inventory = "app/api/teacher/works/[documentId]/change-criteria/route.ts";

export const teacherChangeCriteriaGet = defineRoute({
  id: "teacher.change-criteria.get",
  method: "GET",
  path,
  inventory,
  access: "course_teacher",
  summary:
    "The caller's own links between the changed blocks of two versions of a work and the criteria of its rubric, for exactly this pair of versions: {documentId, fromRevision, toRevision, rubricVersion, links}, one {blockId, criterionId} per linked block, ordered by blockId, at most 1000. A block without a link is absent, and the client shows it as without a criterion; the server never proposes a criterion. Only links to the latest rubric version are given; rubricVersion is 0 and the criteria are the six default ones while the teacher set no rubric. fromRevision must be lower than toRevision, otherwise, and for a malformed query, 422. Both must be versions the teacher sees in the versions of the work; they need not be submitted. Only the teacher of the work reads her own links: the student, another teacher, an unknown or malformed work and a version the teacher does not see give one 404.",
  request: {
    params: closed({ documentId: WorkId }),
    query: closed({ fromRevision: RevisionText, toRevision: RevisionText }),
  },
  responses: [
    {
      status: 200,
      description: "the links of this pair of versions, possibly none",
      body: closed({
        documentId: WorkId,
        fromRevision: Revision,
        toRevision: Revision,
        rubricVersion: RubricVersion,
        links: Type.Array(closed({ blockId: BlockId, criterionId: CriterionId }), {
          maxItems: CHANGE_CRITERIA_MAX,
        }),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const teacherChangeCriterionPut = defineRoute({
  id: "teacher.change-criterion.put",
  method: "PUT",
  path,
  inventory,
  access: "course_teacher",
  summary:
    "The teacher of the work links one block of a comparison of two versions to one criterion of the latest rubric version, in place of the one it had, or removes the link with criterionId null (also when there is none). The body is exactly {fromRevision, toRevision, blockId, criterionId}, at most 1 KiB, sent as application/json. Answers the kept {fromRevision, toRevision, rubricVersion, blockId, criterionId}. The link holds for exactly this pair of versions. The server does not check that the block exists in them. fromRevision not lower than toRevision, a malformed body and a link above 1000 for one pair are 422. The student, another teacher, an unknown or malformed work, a version the teacher does not see and a criterion that is not in the latest rubric version give one 404. The author comes from the session, never from the body. The work, its evidence and its submission are unchanged.",
  request: {
    params: closed({ documentId: WorkId }),
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: closed({
      fromRevision: Revision,
      toRevision: Revision,
      blockId: BlockId,
      criterionId: Type.Union([CriterionId, Type.Null()]),
    }),
  },
  responses: [
    {
      status: 200,
      description: "the link as it is kept now",
      body: closed({
        fromRevision: Revision,
        toRevision: Revision,
        rubricVersion: RubricVersion,
        blockId: BlockId,
        criterionId: Type.Union([CriterionId, Type.Null()]),
      }),
      headers: ["cache-control"],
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

export const changeCriteriaRoutes = [teacherChangeCriteriaGet, teacherChangeCriterionPut] as const;
