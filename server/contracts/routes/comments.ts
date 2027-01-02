import { Type } from "@sinclair/typebox";

import {
  closed,
  defineRoute,
  error,
  messageKeyOf,
  problemFields,
  type ErrorSpec,
} from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";
import { Criterion } from "./work-interview.ts";

// SRV-1703 (M6.7, Ductus#2052; D-51, N-03, N-05, D-246): delayed publishing of
// a teacher's comments, the teacher's comment bank and the changes of a work
// since the teacher's last review. Ductus has no such routes; the shapes are
// the task's (see the pull request, "Pretpostavke"). Identity, role and
// institution are never in a body: the RPCs take them from the session.
//
//   a draft         a comment only its author reads until published; the
//                   student never gets it from any route (pgTAP 201)
//   the bank        the teacher's saved comment templates (SRV-8B), private to
//                   their author unless shared with one course (ARH-E7); the
//                   student has no route to them
//   the review mark the revision of a work the teacher last reviewed, the
//                   teacher's own record
//   the round       changes-since-review compares two submitted revisions
//                   through the comparison of SRV-9E (V11-RUNDA-PREDANE): from
//                   the last submission at or before the review mark to the
//                   last submission of the work. What the student wrote after
//                   a submission is never in it; the current text is only in
//                   the live view of the work.

const CODE_POINT = "[\\uD800-\\uDBFF][\\uDC00-\\uDFFF]";
const END = "(?![\\s\\S])";
/** isDocumentId: 1 to 256 code points, trimmed, no control character (as live.ts). */
export const WorkId = Type.String({
  pattern: `^(?!\\s)(?:${CODE_POINT}|[^\\u0000-\\u001f\\u007f-\\u009f\\uD800-\\uDFFF]){1,256}(?<!\\s)${END}`,
});
export const Id = Type.String({
  pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
});
/**
 * A comment: 1 to 2000 code points with a non-space (as a comment). NFC, no
 * control character but newline and tab and no bidi control stay the server's (422).
 */
export const CommentText = Type.String({
  pattern: `^(?=[\\s\\S]*\\S)(?:${CODE_POINT}|[^\\uD800-\\uDFFF]){1,2000}${END}`,
});
const anchorText = (max: number) =>
  Type.String({ pattern: `^(?:${CODE_POINT}|[^\\uD800-\\uDFFF]){0,${max}}${END}` });
const Hint = Type.Integer({ minimum: 0, maximum: 1_000_000 });
/** isTextAnchorInput as collaboration.comments.post: exactly six fields; startHint < endHint is the server's (422). */
/** A node id of the document (isNodeId), as a text anchor names its paragraph. */
export const NodeId = Type.String({
  pattern:
    "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$",
});
export const TextAnchor = closed({
  nodeId: NodeId,
  quote: Type.String({ pattern: `^(?:${CODE_POINT}|[^\\uD800-\\uDFFF]){1,500}${END}` }),
  prefix: anchorText(64),
  suffix: anchorText(64),
  startHint: Hint,
  endHint: Hint,
});
export const Instant = Type.String({
  pattern: `^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z${END}`,
});
const Revision = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
const literals = <T extends string>(values: readonly T[]) =>
  Type.Union(values.map((value) => Type.Literal(value)));

/** The kinds of the comment bank (Q-6); a comment may carry one. */
const TEMPLATE_KIND = literals(["must", "sugg", "q", "praise"]);

const Draft = closed({
  threadId: Id,
  commentId: Id,
  /** 1 opens a thread, more is a reply. */
  position: Type.Integer({ minimum: 1, maximum: 10_000 }),
  text: Type.String(),
  /** The anchor of the thread as stored; null for a general comment. */
  anchor: Type.Union([Type.Object({}, { additionalProperties: true }), Type.Null()]),
  state: literals(["open", "answered", "resolved"]),
  /** The 5-minute window of writing (P-03), never the exact instant. */
  createdWindow: Instant,
  /** Optional in the schema only so older clients stay valid; the server always sends it (null = no kind). */
  kind: Type.Optional(Type.Union([TEMPLATE_KIND, Type.Null()])),
  /**
   * Optional in the schema only so older clients stay valid; the server always sends it. The rubric
   * criterion linked to the thread (OC-22, collaboration.comment-criterion.post), on the draft that
   * opens it; null for none and on a reply. The comment keeps it when it is published.
   */
  criterion: Type.Optional(Type.Union([Criterion, Type.Null()])),
});

export const workCommentDraftsGet = defineRoute({
  id: "work.comment-drafts.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/comment-drafts",
  inventory: "app/api/works/[documentId]/comment-drafts/route.ts",
  access: "course_teacher",
  summary:
    "The caller's own unpublished comments on a work (D-51), in the order of their threads, at most 1000. Only a teacher of the work has any; the student and everyone else get the same 404 as for a work that is not there (C-23). A draft is read by no one but its author until it is published.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description: "the caller's drafts, possibly none",
      body: closed({ drafts: Type.Array(Draft, { maxItems: 1000 }) }),
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const workCommentDraftsPost = defineRoute({
  id: "work.comment-drafts.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/comment-drafts",
  inventory: "app/api/works/[documentId]/comment-drafts/route.ts",
  access: "course_teacher",
  summary:
    "Writes a draft the student does not see until the teacher publishes (D-51): {text, anchor} opens a draft thread on a paragraph (201 {threadId}), {threadId, text} drafts a reply to a thread of the work (201 {commentId}); a reply to a resolved thread is 409. The text is 1 to 2000 characters with a non-space, NFC, no control character but newline and tab, no bidi control; at most 8 KiB, sent as application/json. At most 500 drafts of one teacher on one work (422). Only a teacher of the work may; every other caller gets 404.",
  request: {
    params: closed({ documentId: WorkId }),
    contentType: "application/json",
    maxBodyBytes: 8 * 1024,
    body: Type.Union([
      closed({ text: CommentText, anchor: TextAnchor }),
      closed({ threadId: Id, text: CommentText }),
    ]),
  },
  responses: [
    {
      status: 201,
      description: "the new draft: its thread for a new one, its comment for a reply",
      body: Type.Union([closed({ threadId: Id }), closed({ commentId: Id })]),
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(404, "not_found"),
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

export const workCommentDraftsSecondPost = defineRoute({
  id: "work.comment-drafts-second.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/comment-drafts/v2",
  inventory: "app/api/works/[documentId]/comment-drafts/v2/route.ts",
  access: "course_teacher",
  summary:
    "Writes a draft thread the student does not see until the teacher publishes (D-51), as work.comment-drafts.post does for a new thread, and more: {text, anchor, kind?} where anchor is a text anchor or null (a general comment on the whole work, no paragraph) and kind, one of must, sugg, q, praise (the kinds of the comment bank), is optional (missing or null is none; EDI-R20). 201 {threadId}. The kind is shown to the student when the draft is published. A reply is drafted on work.comment-drafts.post. The text is 1 to 2000 characters with a non-space, NFC, no control character but newline and tab, no bidi control; at most 8 KiB, sent as application/json. At most 500 drafts of one teacher on one work (422). Only a teacher of the work may; every other caller gets 404.",
  request: {
    params: closed({ documentId: WorkId }),
    contentType: "application/json",
    maxBodyBytes: 8 * 1024,
    body: closed({
      text: CommentText,
      anchor: Type.Union([TextAnchor, Type.Null()]),
      kind: Type.Optional(Type.Union([TEMPLATE_KIND, Type.Null()])),
    }),
  },
  responses: [{ status: 201, description: "the new draft thread", body: closed({ threadId: Id }) }],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

export const workCommentDraftDelete = defineRoute({
  id: "work.comment-draft.delete",
  method: "DELETE",
  path: "/api/v1/comment-drafts/{commentId}",
  inventory: "app/api/comment-drafts/[commentId]/route.ts",
  access: "course_teacher",
  summary:
    "Removes a draft of the caller. A thread left with no published comment goes with its last draft. A published comment, another's draft and one that is not there all answer 404.",
  request: { params: closed({ commentId: Id }) },
  responses: [{ status: 204, description: "removed" }],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

export const workCommentsPublishPost = defineRoute({
  id: "work.comments.publish.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/comments/publish",
  inventory: "app/api/works/[documentId]/comments/publish/route.ts",
  access: "course_teacher",
  summary:
    "Gives every draft of the caller on the work to the student at one instant (D-51) and answers how many. A teacher's published reply makes an answered thread open. No draft is 409. Only a teacher of the work may; every other caller gets 404. No body.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description: "the number of comments published",
      body: closed({ published: Type.Integer({ minimum: 1, maximum: 100_000 }) }),
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

/** At most 500 drafts of one teacher on one work, so at most 500 ids. */
export const workCommentsPublishSelectedPost = defineRoute({
  id: "work.comments.publish-selected.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/comments/publish-selected",
  inventory: "app/api/works/[documentId]/comments/publish-selected/route.ts",
  access: "course_teacher",
  summary:
    "Publishes the caller's drafts on the work as work.comments.publish.post does, but only when {draftIds} names exactly the comment ids of those drafts (the ones the teacher saw); any difference, or no draft, is 409 and nothing is published. Sent as application/json, at most 32 KiB. Only a teacher of the work may; every other caller gets 404.",
  request: {
    params: closed({ documentId: WorkId }),
    contentType: "application/json",
    maxBodyBytes: 32 * 1024,
    // A repeated id is the port's 409: TypeBox checks uniqueItems with a hash the
    // generated validator does not carry.
    body: closed({ draftIds: Type.Array(Id, { minItems: 1, maxItems: 500 }) }),
  },
  responses: [
    {
      status: 200,
      description: "the number of comments published",
      body: closed({ published: Type.Integer({ minimum: 1, maximum: 100_000 }) }),
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(404, "not_found"),
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

/**
 * SRV-V17-BANK-EDIT: a short label of the teacher's on an entry, 1 to 40 code
 * points with a non-space and no control character (null = none). NFC and
 * the like stay as for a comment.
 */
const Label = Type.String({
  description: "A short label of the teacher's, 1 to 40 characters, NFC; null or missing is none.",
  pattern: `^(?=[^\\u0000-\\u001f\\u007f-\\u009f]*\\S)(?:${CODE_POINT}|[^\\u0000-\\u001f\\u007f-\\u009f\\uD800-\\uDFFF]){1,40}${END}`,
});
/** NTE-BAN-1-SRV: what an entry of the bank is about; null or missing is none. */
const TEMPLATE_CATEGORY = Type.Union([
  literals(["structure", "citation", "language", "content"]),
  Type.Null(),
]);
/** The course an entry is shared with; null for a private one. */
const SharedCourseId = Type.Union([Id, Type.Null()]);

/** The reason of the 422 for a course the caller does not teach, and the key of its text. */
export const COURSE_NOT_TAUGHT = "course_not_taught";
export const COURSE_NOT_TAUGHT_KEY = "errors.courseNotTaught";
/** 422 of saving and replacing a bank entry; one answer for every course the caller may not share with. */
const BANK_INVALID_INPUT: ErrorSpec = {
  status: 422,
  code: "invalid_input",
  key: messageKeyOf("invalid_input"),
  body: Type.Object(
    {
      error: Type.Literal("invalid_input"),
      ...problemFields("invalid_input", 422),
      reason: Type.Optional(
        Type.Literal(COURSE_NOT_TAUGHT, {
          description:
            "Only when sharedCourseId names a course the caller does not teach, one of another institution or an unknown one; absent for an invalid body and a full bank.",
        }),
      ),
      reasonKey: Type.Optional(
        Type.Literal(COURSE_NOT_TAUGHT_KEY, {
          description: "The key of the reason's text in the server's catalogue (locales).",
        }),
      ),
    },
    { additionalProperties: false },
  ),
};
const BankEntry = closed({
  id: Id,
  kind: TEMPLATE_KIND,
  text: Type.String(),
  // Optional in the schema so that adding it does not break a client (scripts/check-breaking.ts); the server always sends it.
  label: Type.Optional(Type.Union([Label, Type.Null()])),
  // Optional for the same reason; the server always sends it.
  category: Type.Optional(TEMPLATE_CATEGORY),
  // Sent only on Prefer: include-shared-entries; older clients reject an unknown field.
  sharedCourseId: Type.Optional(SharedCourseId),
  /** True for the caller's own entry, false for one a co-teacher shares. */
  mine: Type.Optional(Type.Boolean()),
  createdAt: Instant,
});

export const teacherCommentBankGet = defineRoute({
  id: "teacher.comment-bank.get",
  method: "GET",
  path: "/api/v1/teacher/comment-bank",
  inventory: "app/api/teacher/comment-bank/route.ts",
  access: "teacher",
  summary:
    "The caller's own comment bank (N-03): saved comments, oldest first, at most 200. It belongs to its author alone (D-130); no one else, a student included, reads or lists it, and it is not part of any view of a work.",
  description:
    "Without the header Prefer: include-shared-entries the answer has the caller's own entries alone, with neither sharedCourseId nor mine. With it an entry its owner shares with a course is also listed for the other open teachers of that course, for as long as both teach it; a student never sees one. mine is false on such an entry, and nothing says whose it is. sharedCourseId is the course, null for a private entry. The caller's own entries come first and are never left out; shared ones follow, oldest first, up to 200 entries together.",
  request: {},
  responses: [
    {
      status: 200,
      description: "the caller's bank, possibly empty",
      body: closed({ entries: Type.Array(BankEntry, { maxItems: 200 }) }),
    },
  ],
  errors: [error(401, "unauthorized"), error(503, "unavailable")],
});

export const teacherCommentBankPost = defineRoute({
  id: "teacher.comment-bank.post",
  method: "POST",
  path: "/api/v1/teacher/comment-bank",
  inventory: "app/api/teacher/comment-bank/route.ts",
  access: "teacher",
  summary:
    "Saves a comment in the caller's bank: {text, kind}, kind one of must, sugg, q, praise; the text is as a comment's; at most 4 KiB, sent as application/json. At most 200 entries (422). Only a teacher whose role is confirmed may; every other caller gets 404.",
  description:
    "sharedCourseId shares the entry with one course the caller is an open teacher of; absent or null keeps it private. A course the caller does not teach, one of another institution and an unknown one are the same 422 invalid_input with the reason course_not_taught. Only the caller's own entries count towards the 200.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 4 * 1024,
    body: closed({
      text: CommentText,
      kind: TEMPLATE_KIND,
      label: Type.Optional(Type.Union([Label, Type.Null()])),
      category: Type.Optional(TEMPLATE_CATEGORY),
      sharedCourseId: Type.Optional(SharedCourseId),
    }),
  },
  responses: [
    {
      status: 201,
      description: "the saved entry",
      body: closed({ id: Id, createdAt: Instant }),
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    BANK_INVALID_INPUT,
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

export const teacherCommentBankPut = defineRoute({
  id: "teacher.comment-bank-entry.put",
  method: "PUT",
  path: "/api/v1/teacher/comment-bank/{entryId}",
  inventory: "app/api/teacher/comment-bank/[entryId]/route.ts",
  access: "teacher",
  summary:
    "Replaces text, kind and label of an entry of the caller's bank: {text, kind, label?} as when saving; a missing label or null leaves the entry without one. The creation time stays. Another teacher's entry and one that is not there answer 404 (an invalid body is refused first, as when saving); at most 4 KiB, sent as application/json.",
  description:
    "An absent sharedCourseId leaves the sharing as it is, null ends it, and a course shares the entry with it instead; a course the caller does not teach (any more), one of another institution and an unknown one are the same 422 invalid_input with the reason course_not_taught. Only the owner changes an entry: a shared one of a co-teacher answers 404.",
  request: {
    params: closed({ entryId: Id }),
    contentType: "application/json",
    maxBodyBytes: 4 * 1024,
    body: closed({
      text: CommentText,
      kind: TEMPLATE_KIND,
      label: Type.Optional(Type.Union([Label, Type.Null()])),
      category: Type.Optional(TEMPLATE_CATEGORY),
      sharedCourseId: Type.Optional(SharedCourseId),
    }),
  },
  responses: [{ status: 204, description: "replaced" }],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    BANK_INVALID_INPUT,
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

export const teacherCommentBankDelete = defineRoute({
  id: "teacher.comment-bank.delete",
  method: "DELETE",
  path: "/api/v1/teacher/comment-bank/{entryId}",
  inventory: "app/api/teacher/comment-bank/[entryId]/route.ts",
  access: "teacher",
  summary:
    "Removes an entry of the caller's bank. Another teacher's entry and one that is not there answer 404.",
  description:
    "Only the owner removes an entry: a shared one of a co-teacher answers 404. A removed entry is gone for the co-teachers too.",
  request: { params: closed({ entryId: Id }) },
  responses: [{ status: 204, description: "removed" }],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

export const workReviewPost = defineRoute({
  id: "work.review.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/review",
  inventory: "app/api/works/[documentId]/review/route.ts",
  access: "course_teacher",
  summary:
    "Records the current revision of the work as the one the caller has just reviewed (N-05); a later review moves it on. The revision comes from the record, never from the body (there is none). The mark is the teacher's own and the student never reads it. A work with no revision yet is 409. Only a teacher of the work may; every other caller gets 404.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description: "the revision now marked reviewed and when",
      body: closed({ reviewedRevision: Revision, reviewedAt: Instant }),
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

// ARH-C1 (Ductus#2077): the seen revision has a route of its own, because a body
// on work.review.post, which has none, would break its clients.
export const workReviewSecondPost = defineRoute({
  id: "work.review-second.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/review/v2",
  inventory: "app/api/works/[documentId]/review/v2/route.ts",
  access: "course_teacher",
  summary:
    "Records the revision the caller has seen as reviewed, as work.review.post does for the current one. A seen revision newer than the current one, and a work with no revision yet, are 409. The mark never goes back: for a revision older than the mark the answer is the mark that stands, with its instant. The mark is the teacher's own and the student never reads it. Only a teacher of the work may; every other caller gets 404.",
  request: {
    params: closed({ documentId: WorkId }),
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: closed({ reviewedRevision: Revision }),
  },
  responses: [
    {
      status: 200,
      description: "the revision now marked reviewed and when",
      body: closed({ reviewedRevision: Revision, reviewedAt: Instant }),
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(404, "not_found"),
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

const ChangeBlock = Type.Union([
  closed({
    kind: literals(["paragraph", "bulletItem", "quote"]),
    text: Type.String(),
    change: literals(["unchanged", "removed", "added"]),
  }),
  closed({
    kind: Type.Literal("heading"),
    level: Type.Integer({ minimum: 1, maximum: 6 }),
    text: Type.String(),
    change: literals(["unchanged", "removed", "added"]),
  }),
]);

const MovePlace = closed({
  position: Type.Integer({ minimum: 0, maximum: 10_000 }),
  heading: Type.Union([Type.String(), Type.Null()]),
});

const BlockMove = closed({
  nodeId: Type.String({ minLength: 1, maxLength: 64 }),
  state: literals(["moved", "changed"]),
  /** Only with changed: the text is the same, the marker or the start of the list item is another (v5 §2.16, §2.17). */
  formatting: Type.Optional(Type.Literal(true)),
  from: MovePlace,
  to: MovePlace,
});

/**
 * SRV-V21-REVIEWEDAT: when the caller last marked the work reviewed (the
 * reviewedAt of work.review.post), null exactly when reviewedRevision is null.
 * Optional only because a field added to a published response must be
 * (scripts/check-breaking.ts); this server always sends it.
 */
const ReviewedAt = Type.Union([Instant, Type.Null()]);
const REVIEWED_AT_TEXT =
  " reviewedAt is when the caller last marked the work reviewed (the reviewedAt of work.review.post), null exactly when reviewedRevision is null; the server always sends it.";

export const workChangesSinceReviewGet = defineRoute({
  id: "work.changes-since-review.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/changes-since-review",
  inventory: "app/api/works/[documentId]/changes-since-review/route.ts",
  access: "course_teacher",
  summary:
    "What the student changed since the caller's last review (N-05): the difference by blocks between the reviewed revision and the current one, from the version comparison of SRV-9E, every block once as unchanged, removed or added, in order, at most 5000 per version. reviewedRevision is null before the first review (no baseline: changed is false and blocks is empty); when nothing changed since, changed is false and blocks is empty. Read like a replay, so a teacher's read writes a row of the access log. Only a teacher of the work may; every other caller gets 404.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description:
        "the changes of the round since the last review, between two submitted revisions. fromRevision is the last submission at or before reviewedRevision and toRevision is the last submission of the work. currentRevision reports how far the live text is. blocks and moves describe only the submitted range. If a submission is missing or the range is empty, changed is false and both lists are empty. The server always sends fromRevision and toRevision. moves names blocks that kept their id. moved means the same text at another position. changed means the same id with different text. changed is true if there is a move entry or a block is added or removed, including when moved blocks have identical text. from and to give the block index and nearest preceding heading (null before the first heading) in the two submitted revisions." +
        REVIEWED_AT_TEXT,
      body: closed({
        reviewedRevision: Type.Union([Revision, Type.Null()]),
        reviewedAt: Type.Optional(ReviewedAt),
        currentRevision: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
        fromRevision: Type.Optional(Type.Union([Revision, Type.Null()])),
        toRevision: Type.Optional(Type.Union([Revision, Type.Null()])),
        changed: Type.Boolean(),
        blocks: Type.Array(ChangeBlock, { maxItems: 10_000 }),
        moves: Type.Optional(Type.Array(BlockMove, { maxItems: 10_000 })),
      }),
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

const StructuredChange = literals(["unchanged", "removed", "added"]);
const TableCellIndex = Type.Integer({ minimum: 0, maximum: 2999 });
const TableCellSpan = Type.Integer({ minimum: 1, maximum: 3000 });
/**
 * The node of a structured block (SRV-V21-BLOKID): its id in the revision it
 * is shown from, the same id a text anchor names as nodeId. Optional and
 * additive: a block whose node has no id the server reads has none.
 */
const BlockId = Type.Optional(NodeId);
/** ChangeBlock with the node it is in; the same shape, so the change stays additive. */
const StructuredTextBlock = Type.Union([
  closed({
    kind: literals(["paragraph", "bulletItem", "quote"]),
    text: Type.String(),
    change: literals(["unchanged", "removed", "added"]),
    blockId: BlockId,
  }),
  closed({
    kind: Type.Literal("heading"),
    level: Type.Integer({ minimum: 1, maximum: 6 }),
    text: Type.String(),
    change: literals(["unchanged", "removed", "added"]),
    blockId: BlockId,
  }),
]);
/** One source of a v5 citation (§2.13), as the document writes it. */
const CitedSource = {
  sourceId: Type.String(),
  locator: Type.Optional(Type.String()),
  locatorKind: Type.Optional(Type.String()),
  prefix: Type.Optional(Type.String()),
  purpose: Type.Optional(Type.String()),
  suffix: Type.Optional(Type.String()),
  suppressAuthor: Type.Optional(Type.Literal(true)),
  via: Type.Optional(Type.String()),
};
const StructuredChangeBlock = Type.Union([
  StructuredTextBlock,
  closed({
    kind: Type.Literal("table"),
    rows: Type.Array(Type.Array(Type.String({ maxLength: 2000 }), { minItems: 1 }), {
      minItems: 1,
    }),
    header: Type.Boolean(),
    stripes: Type.Boolean(),
    landscape: Type.Boolean(),
    title: Type.Optional(Type.String()),
    source: Type.Optional(Type.String()),
    headerFill: Type.Optional(Type.String()),
    /** v5 §2.5; absent means columns of equal width. */
    columnWidths: Type.Optional(Type.Array(Type.Integer({ minimum: 10 }), { minItems: 1 })),
    /** v5 §2.8 to §2.11: the look of the table; absent means as wide as the text, rows by their text, left. */
    widthPercent: Type.Optional(Type.Integer({ minimum: 20, maximum: 99 })),
    align: Type.Optional(Type.Union([Type.Literal("center"), Type.Literal("right")])),
    rowHeights: Type.Optional(
      Type.Array(Type.Integer({ minimum: 0, maximum: 400 }), { minItems: 1 }),
    ),
    columnAligns: Type.Optional(
      Type.Array(
        Type.Union([Type.Literal("left"), Type.Literal("center"), Type.Literal("right")]),
        { minItems: 1 },
      ),
    ),
    /** v5 §2.33: absent means no column stands on the decimal separator. */
    decimalColumns: Type.Optional(Type.Array(Type.Integer({ minimum: 0 }), { minItems: 1 })),
    /** v5 §2.14 and §2.15: absent means at the top, and every cell as its column and its table. */
    verticalAlign: Type.Optional(Type.Union([Type.Literal("center"), Type.Literal("bottom")])),
    cellAligns: Type.Optional(
      Type.Array(
        closed({
          column: TableCellIndex,
          row: TableCellIndex,
          horizontal: Type.Optional(literals(["left", "center", "right"])),
          vertical: Type.Optional(literals(["top", "center", "bottom"])),
        }),
        { minItems: 1 },
      ),
    ),
    /** v5 §2.25 and §2.26: absent means every line, and no text under the table. */
    lineStyle: Type.Optional(Type.Literal("noVertical")),
    /** The other border choices of §2.25; apart, so the published values of `lineStyle` stay. */
    tableBorder: Type.Optional(literals(["none", "outer", "three"])),
    note: Type.Optional(Type.String()),
    /** v5 §2.30: the formulas whose values stand in the cells. */
    cellFormulas: Type.Optional(
      Type.Array(closed({ column: TableCellIndex, formula: Type.String(), row: TableCellIndex }), {
        minItems: 1,
      }),
    ),
    /** v5 §2.38: the citations after the text of the cells. */
    cellCitations: Type.Optional(
      Type.Array(
        closed({
          column: TableCellIndex,
          row: TableCellIndex,
          ...CitedSource,
          also: Type.Optional(Type.Array(closed(CitedSource), { minItems: 1 })),
        }),
        { minItems: 1 },
      ),
    ),
    cellFills: Type.Optional(
      Type.Array(
        closed({
          color: Type.String(),
          column: TableCellIndex,
          row: TableCellIndex,
        }),
      ),
    ),
    merges: Type.Optional(
      Type.Array(
        closed({
          column: TableCellIndex,
          columnSpan: TableCellSpan,
          row: TableCellIndex,
          rowSpan: TableCellSpan,
        }),
      ),
    ),
    change: StructuredChange,
    blockId: BlockId,
  }),
  closed({
    kind: Type.Literal("codeBlock"),
    text: Type.String(),
    language: Type.Optional(Type.String()),
    caption: Type.Optional(Type.String()),
    highlightLines: Type.Optional(Type.Array(closed({ from: Type.Integer(), to: Type.Integer() }))),
    origin: Type.Optional(
      closed({
        fileName: Type.Optional(Type.String()),
        fromLine: Type.Integer(),
        toLine: Type.Integer(),
      }),
    ),
    role: Type.Optional(
      Type.Union([Type.Literal("output"), Type.Literal("before"), Type.Literal("after")]),
    ),
    change: StructuredChange,
    blockId: BlockId,
  }),
]);

export const workChangesSinceReviewStructuredGet = defineRoute({
  id: "work.changes-since-review-structured.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/changes-since-review/structured",
  inventory: "app/api/works/[documentId]/changes-since-review/structured/route.ts",
  access: "course_teacher",
  summary:
    "The structured difference between the last submission at or before the teacher's review and the latest submission. The teacher must have access to the work. The current revision reports the live revision without including live text.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description:
        "Text, tables and code blocks from the two submitted revisions only. Tables carry rows and layout attributes, and code blocks preserve line breaks. Each block may name its node as blockId, the id a comment anchor names as nodeId: a removed block by its id in fromRevision, an added or unchanged block by its id in toRevision. Moves name stable block IDs and positions in the submitted revisions. When there is no submitted range, changed is false and both lists are empty. If a submitted block cannot be projected, the whole comparison is unavailable." +
        REVIEWED_AT_TEXT,
      body: closed({
        reviewedRevision: Type.Union([Revision, Type.Null()]),
        reviewedAt: Type.Optional(ReviewedAt),
        currentRevision: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
        fromRevision: Type.Union([Revision, Type.Null()]),
        toRevision: Type.Union([Revision, Type.Null()]),
        changed: Type.Boolean(),
        blocks: Type.Array(StructuredChangeBlock, { maxItems: 10_000 }),
        moves: Type.Array(BlockMove, { maxItems: 10_000 }),
      }),
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const workSubmittedRoundGet = defineRoute({
  id: "work.submitted-round.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/submitted-round",
  inventory: "app/api/works/[documentId]/submitted-round/route.ts",
  access: "student_owner",
  summary: "The student owner compares the two latest distinct revisions submitted for this work.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description:
        "The verified text difference between two submitted revisions. With one submission, fromRevision is null. With no submission, both revisions are null. In either case changed is false and blocks is empty. The response includes only submitted text and does not include any teacher review state.",
      body: closed({
        fromRevision: Type.Union([Revision, Type.Null()]),
        toRevision: Type.Union([Revision, Type.Null()]),
        changed: Type.Boolean(),
        blocks: Type.Array(ChangeBlock, { maxItems: 10_000 }),
      }),
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const commentsRoutes = [
  workCommentDraftsGet,
  workCommentDraftsPost,
  workCommentDraftsSecondPost,
  workCommentDraftDelete,
  workCommentsPublishPost,
  workCommentsPublishSelectedPost,
  teacherCommentBankGet,
  teacherCommentBankPost,
  teacherCommentBankPut,
  teacherCommentBankDelete,
  workReviewPost,
  workReviewSecondPost,
  workChangesSinceReviewGet,
  workChangesSinceReviewStructuredGet,
  workSubmittedRoundGet,
] as const;
