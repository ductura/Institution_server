import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { SegmentRef } from "./assistant-match.ts";
import { WorkId } from "./collaboration.ts";
import { MUTATION_GUARD } from "./shared.ts";

// IZVJ-UKLONI-IZVOR-SRV (Ductus#2074; Daniel 18 Dec 2026, c.7826641994 point 3):
// a teacher of a work excludes one item of the work's report, with a reason
// that is required: a range of origin of a revision (work.origin-segments.get)
// or a finding of the match with the assistant (work.assistant-match.get), for
// example the template of the assignment, the student's own earlier work or a
// quoted passage. The report itself is never changed: those two routes answer
// exactly as before, and an exclusion is a record above them that names its
// item. An exclusion is never removed or rewritten; a teacher may restore the
// item, again with a reason, and may exclude it again later as a new
// exclusion. The student who owns the work reads the same record as the
// teachers: who (the name, and the reader role at the time), when and why. No
// share, no band, no score. Only a reader of the work writes (the teacher of
// the course or of the seminar group, the mentor), never the owner; the
// relation decides, never a role alone (C-23). Database: app.exclude_from_report,
// app.restore_to_report, app.report_exclusions (20261226110000).

/** The closed list of the reasons for an exclusion. */
export const REPORT_EXCLUSION_REASONS = [
  "assignment_template",
  "own_earlier_work",
  "quotation",
  "other",
] as const;
export type ReportExclusionReason = (typeof REPORT_EXCLUSION_REASONS)[number];

/** The most exclusions of one work. */
export const REPORT_EXCLUSIONS_MAX = 1000;
/** The longest text of a reason, in code points. */
export const REPORT_EXCLUSION_TEXT_MAX = 2000;
/** The largest body of an exclusion or a restoration. */
export const REPORT_EXCLUSION_MAX_BODY_BYTES = 16 * 1024;

export const ExclusionUuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });
/** A block of the document: its node id, as work.origin-segments.get gives it. */
const BlockId = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
});
/** The text of a reason: 1 to 2000 characters, NFC, not blank, no control character but newline and tab. */
export const ExclusionText = Type.String({ minLength: 1, maxLength: REPORT_EXCLUSION_TEXT_MAX });
export const ExclusionReason = Type.Union(
  REPORT_EXCLUSION_REASONS.map((reason) => Type.Literal(reason)),
);

/** A range of origin of one revision, exactly as work.origin-segments.get gives it. */
const OriginSegmentTarget = closed({
  kind: Type.Literal("origin_segment"),
  revision: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
  blockId: BlockId,
  start: Type.Integer({ minimum: 0, maximum: 9_999_999 }),
  end: Type.Integer({ minimum: 1, maximum: 10_000_000 }),
});
/** A finding of the match with the assistant, exactly as work.assistant-match.get gives it. */
const AssistantMatchTarget = closed({
  kind: Type.Literal("assistant_match"),
  segmentRef: SegmentRef,
  messageId: ExclusionUuid,
});
const Target = Type.Union([OriginSegmentTarget, AssistantMatchTarget]);

/** Who: the name the identity provider released (null when none) and the reader role at the time. */
const Actor = closed({
  name: Type.Union([Type.String({ minLength: 1, maxLength: 511 }), Type.Null()]),
  role: Type.Union([
    Type.Literal("teacher"),
    Type.Literal("mentor"),
    Type.Literal("seminar_teacher"),
  ]),
});
const Restoration = closed({ text: ExclusionText, restoredBy: Actor, restoredAt: Instant });

/** What every exclusion records, whatever its item is. */
export const EXCLUSION_RECORD = {
  reason: ExclusionReason,
  text: ExclusionText,
  excludedBy: Actor,
  excludedAt: Instant,
  /** The restoration of the item, null while the exclusion stands. */
  restoration: Type.Union([Restoration, Type.Null()]),
};

export const ReportExclusion = closed({
  exclusionId: ExclusionUuid,
  target: Target,
  ...EXCLUSION_RECORD,
});

export const EXCLUSION_REFUSALS = [
  ...MUTATION_GUARD,
  error(401, "unauthorized"),
  error(415, "unsupported_media_type"),
  error(400, "invalid_json"),
  error(422, "invalid_input"),
  error(404, "not_found"),
  error(409, "conflict"),
  error(503, "unavailable"),
];

export const reportExclusionsGet = defineRoute({
  id: "work.report-exclusions.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/report-exclusions",
  inventory: "app/api/works/[documentId]/report-exclusions/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "The exclusions of items of a work's report, in the order made: each with its item (a range of origin {kind: origin_segment, revision, blockId, start, end} or a finding of the match {kind: assistant_match, segmentRef, messageId}), the reason from a closed list and its text, who excluded it (the name, null when none was released, and the reader role) and when, and its restoration (text, who, when) or null while it stands. Restored exclusions stay in the list. The same answer for the student who owns the work and for its readers. The report itself (work.origin-segments.get, work.assistant-match.get) is unchanged. While the match with the assistant is off, exclusions of its findings are not listed. Another's, an unknown or a malformed work returns 404.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description: "the exclusions, possibly none",
      body: closed({
        exclusions: Type.Array(ReportExclusion, { maxItems: REPORT_EXCLUSIONS_MAX }),
      }),
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const reportExclusionsPost = defineRoute({
  id: "work.report-exclusions.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/report-exclusions",
  inventory: "app/api/works/[documentId]/report-exclusions/route.ts",
  access: "course_teacher",
  summary:
    "A reader of the work (the teacher of the course or of the seminar group, the mentor) excludes one item of the work's report, exactly {target, reason, text}: target a range of origin recorded for the work in that revision with exactly that block, start and end, or a finding of the work's match with the assistant; reason one of assignment_template, own_earlier_work, quotation and other; text the reason, 1 to 2000 characters (NFC, not blank, no control character but newline and tab), required. Answers 201 with the exclusion as work.report-exclusions.get lists it. The item itself is not changed. An item that is already excluded and not restored is 409. A body that is not exactly this, or a work that already has 1000 exclusions, is 422. The student who owns the work, anyone without the relation, an item that is not in the report (also a finding while the match is off) and an unknown or malformed work get 404.",
  request: {
    params: closed({ documentId: WorkId }),
    contentType: "application/json",
    maxBodyBytes: REPORT_EXCLUSION_MAX_BODY_BYTES,
    body: closed({ target: Target, reason: ExclusionReason, text: ExclusionText }),
  },
  responses: [{ status: 201, description: "the item is excluded", body: ReportExclusion }],
  errors: EXCLUSION_REFUSALS,
});

export const reportExclusionRestorePost = defineRoute({
  id: "work.report-exclusion-restore.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/report-exclusions/{exclusionId}/restore",
  inventory: "app/api/works/[documentId]/report-exclusions/[exclusionId]/restore/route.ts",
  access: "course_teacher",
  summary:
    "A reader of the work restores an excluded item, exactly {text}: the reason, 1 to 2000 characters, as for an exclusion, required. The exclusion stays in the record with its restoration; the item may be excluded again later as a new exclusion. Answers 200 with the exclusion and its restoration. An exclusion already restored is 409. A body that is not exactly this or an exclusion id that is not a UUID is 422. The student who owns the work, anyone without the relation, an exclusion of another work, an unknown exclusion (also of a finding while the match is off) and an unknown or malformed work get 404.",
  request: {
    params: closed({
      documentId: WorkId,
      exclusionId: Type.String({ minLength: 1, maxLength: 64 }),
    }),
    contentType: "application/json",
    maxBodyBytes: REPORT_EXCLUSION_MAX_BODY_BYTES,
    body: closed({ text: ExclusionText }),
  },
  responses: [{ status: 200, description: "the item is restored", body: ReportExclusion }],
  errors: EXCLUSION_REFUSALS,
});

export const reportExclusionRoutes = [
  reportExclusionsGet,
  reportExclusionsPost,
  reportExclusionRestorePost,
] as const;
