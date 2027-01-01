import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { RequestKeyWithConflict } from "./request-key.ts";
import { MUTATION_GUARD, ShownSubmissionId } from "./shared.ts";
import { Criterion, CriterionId, RubricVersion } from "./work-interview.ts";

// Literal port of Ductus 078c780 app/api/comments/[action]/route.ts and
// src/server/collaboration/comments.ts (B-10). Reads are POST too, so a work
// id never lands in a URL. Identity, role, institution and author are never
// in the body: the RPCs take them from the session.

const literals = <T extends string>(values: readonly T[]) =>
  Type.Union(values.map((value) => Type.Literal(value)));
/** A thread or comment id (comments.ts UUID, any case). */
const Id = Type.String({
  pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
});
const CODE_POINT = "[\\uD800-\\uDBFF][\\uDC00-\\uDFFF]";
const END = "(?![\\s\\S])";
/** isDocumentId: 1 to 256 code points, trimmed, no control character. */
export const WorkId = Type.String({
  pattern: `^(?!\\s)(?:${CODE_POINT}|[^\\u0000-\\u001f\\u007f-\\u009f\\uD800-\\uDFFF]){1,256}(?<!\\s)${END}`,
});
/**
 * isCommentBody: 1 to 2000 code points with a non-space. NFC, no control
 * character but newline and tab and no bidi control stay the server's (422).
 */
const CommentBody = Type.String({
  pattern: `^(?=[\\s\\S]*\\S)(?:${CODE_POINT}|[^\\uD800-\\uDFFF]){1,2000}${END}`,
});
const anchorText = (max: number) =>
  Type.String({ pattern: `^(?:${CODE_POINT}|[^\\uD800-\\uDFFF]){0,${max}}${END}` });
const Hint = Type.Integer({ minimum: 0, maximum: 1_000_000 });
/**
 * INT-15-SRV: the revision of the work a new thread is written on, optional
 * in the schema so older bodies stay valid. A teacher must name one, the
 * owning student may; it must exist for the document and be one the caller
 * may read (422 otherwise, one answer for both cases). A reply has its
 * thread's revision.
 */
const Revision = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
/** The quote of a comment's place (ED-OGL-18-MJESTO-SRV): at least `min` and at most 500 code points. */
const placeQuote = (min: 0 | 1) =>
  Type.String({ pattern: `^(?:${CODE_POINT}|[^\\uD800-\\uDFFF]){${min},500}${END}` });
/**
 * ED-OGL-18-MJESTO-SRV: what a comment stands on when it is neither the whole
 * work (no anchor) nor a marked text (a text anchor): the title of the work,
 * or one whole node of the text.
 */
const CommentPlace = Type.Union([
  closed({ type: Type.Literal("title"), quote: placeQuote(1) }),
  closed({
    type: Type.Literal("node"),
    nodeId: Type.String({
      pattern:
        "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$",
    }),
    quote: placeQuote(0),
  }),
]);
const NewThreadRevision = Type.Optional(
  Type.Integer({
    minimum: 1,
    maximum: Number.MAX_SAFE_INTEGER,
    description:
      "The revision of the work the thread is written on: required of a teacher, optional for the owning student. It must exist for the document and be one the caller may read (a teacher's: up to the newest standing submission, or the current revision before there is one; not only the newest); otherwise 422.",
  }),
);

/** isTextAnchorInput: exactly six fields; startHint < endHint is the server's (422). */
const TextAnchor = closed({
  nodeId: Type.String({
    pattern:
      "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$",
  }),
  quote: Type.String({ pattern: `^(?:${CODE_POINT}|[^\\uD800-\\uDFFF]){1,500}${END}` }),
  prefix: anchorText(64),
  suffix: anchorText(64),
  startHint: Hint,
  endHint: Hint,
});

/**
 * ED-D-PRIJEDLOG-SRV: the text that replaces the anchor's quote, 0 to 2000
 * code points; empty removes the quote. NFC, no control and no bidi
 * character and a text other than the quote stay the server's (422). As
 * SuggestionText of collaboration-suggestions.ts, which imports this module.
 */
const CommentSuggestionText = Type.String({
  pattern: `^(?:${CODE_POINT}|[^\\uD800-\\uDFFF]){0,2000}${END}`,
  description:
    "ED-D-PRIJEDLOG-SRV: only a teacher of the work, only on a thread with an anchor. The same call writes the thread and a suggestion of this text for the anchor's quote (collaboration.suggestions), bound to the live state the anchor was checked on; the student owner decides it with /api/v1/suggestions/accept or /reject. A student is 403; a text equal to the quote is 422; a submitted work, a live state that changed and the 500th suggestion of the work are 409. Nothing is written on any refusal.",
});
/** A suggestion id: a lowercase UUID, as the database writes it. */
const CommentSuggestionId = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});

/** Optional on create. Only the teacher of the work, with a named revision. */
const TeacherCommentKind = literals(["must", "sugg", "q", "praise"]);

/** One body per action; the action in the path picks which one the server reads. */
const COMMENT_BODIES = [
  closed({
    anchor: TextAnchor,
    body: CommentBody,
    documentId: WorkId,
    revision: NewThreadRevision,
    kind: Type.Optional(TeacherCommentKind),
    suggestion: Type.Optional(CommentSuggestionText),
    requestKey: RequestKeyWithConflict,
  }),
  closed({ body: CommentBody, threadId: Id, requestKey: RequestKeyWithConflict }),
  closed({ threadId: Id }),
  closed({ commentId: Id }),
  closed({ documentId: WorkId }),
  closed({
    anchor: Type.Null(),
    body: CommentBody,
    documentId: WorkId,
    revision: NewThreadRevision,
    kind: Type.Optional(TeacherCommentKind),
    requestKey: RequestKeyWithConflict,
  }),
] as const;

const Window = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });
/** CommentView: a deleted comment has no text and a deletion window; a standing one the reverse. */
const commentView = (standing: boolean) =>
  closed({
    threadId: Id,
    commentId: Id,
    position: Type.Integer({ minimum: Number.MIN_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER }),
    authorRole: literals(["teacher", "student"]),
    isOwn: Type.Boolean(),
    body: standing ? Type.String() : Type.Null(),
    anchor: Type.Union([Type.Object({}), Type.Null()]),
    state: literals(["open", "answered", "resolved"]),
    createdWindow: Window,
    deletedWindow: standing ? Type.Null() : Window,
    /** Optional in the schema only so older clients stay valid; the server always sends it (null = no kind). */
    kind: Type.Optional(
      Type.Union([TeacherCommentKind, Type.Null()], {
        description:
          "The kind a teacher gave the comment when writing it (must, sugg, q, praise; EDI-R20); null for a comment without one and for every student's.",
      }),
    ),
    /** Optional in the schema only so older clients stay valid; the server always sends it. */
    revision: Type.Optional(
      Type.Union([Revision, Type.Null()], {
        description:
          "The revision of the work the thread was written on; a reply has its thread's. Null for a thread written before revisions were recorded.",
      }),
    ),
    /** Optional in the schema only so older clients stay valid; the server always sends it. */
    round: Type.Optional(
      Type.Union([Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }), Type.Null()], {
        description:
          "ED-KOM-OBAVEZNO-KRUG (D53): the round of the thread, derived: 1 plus the number of submissions (a withdrawn one included) of the work with a revision below the thread's revision. Null when the thread has no revision or the work's submissions are not known to the caller's reader.",
      }),
    ),
    /** Optional in the schema only so older clients stay valid; the server always sends it. */
    mandatory: Type.Optional(
      Type.Boolean({
        description:
          "ED-KOM-OBAVEZNO-KRUG (D43, D62): true when the comment's kind is must; derived, never stored.",
      }),
    ),
    /** Optional in the schema only so older clients stay valid; the server always sends it. */
    confirmed: Type.Optional(
      Type.Boolean({
        description:
          "SRV-ED-KOM-POTVRDA (D47): true when the teacher of the work confirmed the resolution of the thread (collaboration.comment-confirmation.post); the same on every comment of the thread. False while it is not resolved, waits for a confirmation or needs none; any later change of the thread's state clears it.",
      }),
    ),
    /** Optional in the schema only so older clients stay valid; the server always sends it. */
    also: Type.Optional(
      Type.Array(Type.Object({}), {
        maxItems: 20,
        description:
          "SRV-ED-KOM-VISE-MJESTA (D56): the further places of the thread (text anchors, as anchor), in the order the teacher added them (collaboration.comment-place.post). On the opening comment (position 1), like anchor; an empty array on every other comment and on a thread with one place.",
      }),
    ),
    /** Optional in the schema only so older clients stay valid; the server always sends it. */
    place: Type.Optional(
      Type.Union([CommentPlace, Type.Null()], {
        description:
          "ED-OGL-18-MJESTO-SRV: the title or the whole node the thread stands on (collaboration.placed-comment.post), with the quote it had when the comment was written; the client shows the place as changed when the work no longer has that quote there. On the opening comment (position 1), whose anchor is then null. Null on every other comment, on a general comment and on a thread with a text anchor.",
      }),
    ),
    /** Optional in the schema only so older clients stay valid; the server always sends it. */
    criterion: Type.Optional(
      Type.Union([Criterion, Type.Null()], {
        description:
          "OC-22: the rubric criterion a teacher linked to the thread by hand (collaboration.comment-criterion.post), on the opening comment (position 1), beside its place in the text. It says only what the comment is about: no level, points or grade. At rubricVersion 0 the title is the message key workingCriteria.<id>. The student gets it only while the rubric they read has the same criterion. Null on every other comment and on a thread without one.",
      }),
    ),
    /** Optional in the schema only so older clients stay valid; the server always sends it. */
    suggestion: Type.Optional(
      Type.Union(
        [
          closed({
            suggestionId: CommentSuggestionId,
            text: Type.String(),
            state: literals(["pending", "accepted", "rejected"]),
          }),
          Type.Null(),
        ],
        {
          description:
            "ED-D-PRIJEDLOG-SRV: the suggestion written with the thread (create with suggestion), on the opening comment (position 1): its id for /api/v1/suggestions/accept and /reject, its text and its state, also after the student owner decided it. It is for the thread's own anchor, not for a further place. Null on every other comment and on a thread without one.",
        },
      ),
    ),
  });

export const commentsPost = defineRoute({
  id: "collaboration.comments.post",
  method: "POST",
  path: "/api/v1/comments/{action}",
  inventory: "app/api/comments/[action]/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "Comments on a work (B-10). The action picks the body: create {anchor, body, documentId} and reply {body, threadId} answer 200 {id}; resolve and reopen {threadId} and delete {commentId} answer 204; list {documentId} answers 200 {comments}. Exactly those keys, at most 16 KiB; an unknown action is 404. The database decides who may read or write (403); a thread that changed in the meantime is 409.",
  request: {
    params: closed({
      action: literals(["create", "reply", "resolve", "reopen", "delete", "list"]),
    }),
    contentType: "application/json",
    maxBodyBytes: 16 * 1024,
    body: Type.Union([...COMMENT_BODIES]),
  },
  responses: [
    {
      status: 200,
      description: "the new comment's id (create, reply) or the comments (list)",
      body: Type.Union([
        closed({ id: Id }),
        closed({ comments: Type.Array(Type.Union([commentView(true), commentView(false)])) }),
      ]),
    },
    { status: 204, description: "resolved, reopened or deleted" },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(403, "forbidden"),
    error(409, "conflict"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

// Literal port of Ductus 078c780 app/api/revision-requests/[action]/route.ts,
// src/server/collaboration/revision-requests.ts and
// src/domain/collaboration/revision-input.ts (DAN-314 2f). Output uses the
// column names of the RPCs.

/** isRequestId: a lowercase UUID only. */
const RequestId = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
/**
 * isRevisionText: 1 to 2000 code points, no lone surrogate. NFC, a visible
 * character, no control character but newline and tab and no bidi control
 * stay the server's (422).
 */
const RevisionText = Type.String({
  pattern: `^(?:${CODE_POINT}|[^\\uD800-\\uDFFF]){1,2000}${END}`,
});
const RevisionNumber = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const ExpectedSeq = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
const RangeHash = Type.String({ pattern: "^[0-9a-f]{64}$" });
const RevisionKind = literals(["done", "declined"]);
const RevisionState = literals(["open", "responded", "accepted", "reopened", "withdrawn"]);
const Version = Type.Integer({ minimum: 1, maximum: 1000 });
const Seq = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
/**
 * SRV-8D (C-8 "Rok dorade: Da"): the due date of one revision request, a whole
 * UTC minute in the one D-24 spelling (Date.toISOString). Sent only on create
 * and only after the present (422 otherwise); never changed afterwards.
 */
const DueMinute = Type.String({
  pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:00\\.000Z$",
  description:
    "SRV-8D: the due date of the revision request, a whole UTC minute (D-24), later than the present when it is created; it is set only by create and no other action changes it.",
});
/** In an answer: the request's due date, or null when it has none. */
const DueAt = Type.Optional(
  Type.Union([DueMinute, Type.Null()], {
    description:
      "SRV-8D: the due date of the revision request (a whole UTC minute), null without one. Every answer of this server carries it on create and on each list row.",
  }),
);

/** One body per action; the exact JCS bytes of it, as the server reads it. */
const REVISION_BODIES = [
  closed({
    anchor: TextAnchor,
    documentId: WorkId,
    instruction: RevisionText,
    requestedRevision: RevisionNumber,
    requestKey: RequestKeyWithConflict,
    dueAt: Type.Optional(DueMinute),
  }),
  closed({
    expectedSeq: ExpectedSeq,
    explanation: RevisionText,
    kind: RevisionKind,
    requestId: RequestId,
    responseRevision: RevisionNumber,
  }),
  // The hash and the anchor it was computed under travel together (#1831 B).
  closed({
    acceptedAnchor: Type.Null(),
    acceptedRevision: RevisionNumber,
    expectedSeq: ExpectedSeq,
    rangeHash: Type.Null(),
    requestId: RequestId,
  }),
  closed({
    acceptedAnchor: TextAnchor,
    acceptedRevision: RevisionNumber,
    expectedSeq: ExpectedSeq,
    rangeHash: RangeHash,
    requestId: RequestId,
  }),
  closed({
    expectedSeq: ExpectedSeq,
    instruction: RevisionText,
    requestId: RequestId,
    requestedRevision: RevisionNumber,
  }),
  closed({ expectedSeq: ExpectedSeq, requestId: RequestId }),
  closed({ documentId: WorkId }),
] as const;

const current = { row_seq: Seq, version: Version, state: RevisionState };

/** A response and a closing are each whole or absent; accepted_revision only with "accepted". */
const RESPONSE = [
  {
    response_kind: RevisionKind,
    response_explanation: Type.String(),
    response_revision: RevisionNumber,
    response_is_own: Type.Boolean(),
    response_window: Window,
  },
  {
    response_kind: Type.Null(),
    response_explanation: Type.Null(),
    response_revision: Type.Null(),
    response_is_own: Type.Null(),
    response_window: Type.Null(),
  },
] as const;
const CLOSING = [
  {
    closed_as: Type.Literal("accepted"),
    closed_is_own: Type.Boolean(),
    closed_window: Window,
    accepted_revision: RevisionNumber,
    accepted_range_hash: Type.Union([RangeHash, Type.Null()]),
  },
  {
    closed_as: literals(["reopened", "withdrawn"]),
    closed_is_own: Type.Boolean(),
    closed_window: Window,
    accepted_revision: Type.Null(),
    accepted_range_hash: Type.Null(),
  },
  {
    closed_as: Type.Null(),
    closed_is_own: Type.Null(),
    closed_window: Type.Null(),
    accepted_revision: Type.Null(),
    accepted_range_hash: Type.Null(),
  },
] as const;
const ListRow = Type.Union(
  RESPONSE.flatMap((response) =>
    CLOSING.map((closing) =>
      closed({
        request_id: RequestId,
        request_state: RevisionState,
        request_version: Version,
        request_row_seq: Seq,
        anchor: Type.Union([Type.Object({}), Type.Null()]),
        version: Version,
        instruction: Type.String(),
        requested_revision: RevisionNumber,
        opened_is_own: Type.Boolean(),
        opened_window: Window,
        ...response,
        ...closing,
        due_at: DueAt,
      }),
    ),
  ),
);

export const revisionRequestsPost = defineRoute({
  id: "collaboration.revision-requests.post",
  method: "POST",
  path: "/api/v1/revision-requests/{action}",
  inventory: "app/api/revision-requests/[action]/route.ts",
  access: "owner_or_course_teacher",
  summary:
    'Revision requests on a work (DAN-314). The action picks the body, as its exact JCS bytes, at most 16 KiB: create {anchor, documentId, instruction, requestedRevision} answers 200 {request_id, row_seq, version, state}; respond, accept, reopen, rereview and withdraw (with requestId and expectedSeq) answer 200 {outcome: "applied", row_seq, version, state}, or 409 {outcome: "conflict", row_seq, version, state} when expectedSeq is stale; list {documentId} answers 200 {requests}. A malformed id reads as a foreign one (403); a transition the state does not allow is 409 not_allowed; an unknown action is 404.',
  request: {
    params: closed({
      action: literals(["create", "respond", "accept", "reopen", "rereview", "withdraw", "list"]),
    }),
    contentType: "application/json",
    maxBodyBytes: 16 * 1024,
    body: Type.Union([...REVISION_BODIES]),
  },
  responses: [
    {
      status: 200,
      description: "created, applied, or the requests (list)",
      body: Type.Union([
        closed({ request_id: RequestId, ...current, due_at: DueAt }),
        closed({ outcome: Type.Literal("applied"), ...current }),
        closed({ requests: Type.Array(ListRow) }),
      ]),
    },
    {
      status: 409,
      description: "expectedSeq is stale: the current counter, version and state",
      body: closed({ outcome: Type.Literal("conflict"), ...current }),
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(403, "forbidden"),
    error(409, "not_allowed"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

// SRV-ED43-DORADA-POSALJI (Ductus#2058, BLOK ED-43; owner approval in chat on
// 26 Nov 2026): "Pošalji doradu". The student owner sends the revision to the
// teacher for review: the next round of the work and an optional message. A
// route of its own, beside the actions of revision-requests, because a new
// action would change that route's existing schemas (contracts:breaking).
// Database: collaboration.revision_send and collaboration.send_revision
// (20261220180000).

/** The round of a sent revision of one work: 1, 2, 3 … */
const Round = Type.Integer({ minimum: 1, maximum: 1000 });

export const revisionSendPost = defineRoute({
  id: "collaboration.revision-send.post",
  method: "POST",
  path: "/api/v1/revision-send",
  inventory: "app/api/revision-send/route.ts",
  access: "student_owner",
  summary:
    "The student owner of a work sends the revision to the teacher for review (BLOK ED-43): the body is the exact JCS bytes of {documentId, message}, the message to the teacher a revision text or null. The answer is 200 {round}, the next round of the work (1, 2, 3 ...). A round needs a revision request opened or reopened since the previous round, so a repeated send never skips a round: 409 not_allowed otherwise, also on a submitted work. The teacher of the work is 403; anybody else, an unknown work and a malformed id are 404.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 16 * 1024,
    body: closed({ documentId: WorkId, message: Type.Union([RevisionText, Type.Null()]) }),
  },
  responses: [{ status: 200, description: "the round sent", body: closed({ round: Round }) }],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(404, "not_found"),
    error(403, "forbidden"),
    error(409, "not_allowed"),
    error(503, "unavailable"),
  ],
});

// SRV-ED-KOM-POTVRDA (Ductus#2063, ED-CIJELI D47): closing a must comment in
// two steps. The teacher of the work confirms the resolution of a must thread
// ("Potvrdi rješenje") or sends it back to the student ("Vrati studentu") with
// an optional note. A route of its own, beside the actions of comments,
// because a new action would change that route's existing schemas
// (contracts:breaking). Database: collaboration.confirm_comment_thread and
// collaboration.send_back_comment_thread (20261221500000).

/** The note of a send back: a comment text, or null for none. */
const SendBackNote = Type.Union([CommentBody, Type.Null()]);

export const commentConfirmationPost = defineRoute({
  id: "collaboration.comment-confirmation.post",
  method: "POST",
  path: "/api/v1/comment-confirmation/{action}",
  inventory: "app/api/comment-confirmation/[action]/route.ts",
  access: "course_teacher",
  summary:
    "The teacher of the work closes a must comment in two steps (D47). The action picks the body, exactly those keys, at most 16 KiB: confirm {threadId} confirms the resolution of a resolved thread opened by a teacher's published must comment; send-back {threadId, note} opens it again for the student, the note (a comment text, or null for none) being the teacher's reply in it. Both answer 204; the list of comments then shows confirmed, or the thread open again. The student who owns the work is 403; anybody else and a thread that does not exist are 404; a thread that is not resolved, not a must thread or already confirmed is 409; an unknown action is 404.",
  request: {
    params: closed({ action: literals(["confirm", "send-back"]) }),
    contentType: "application/json",
    maxBodyBytes: 16 * 1024,
    body: Type.Union([closed({ threadId: Id }), closed({ note: SendBackNote, threadId: Id })]),
  },
  responses: [{ status: 204, description: "confirmed, or sent back to the student" }],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

// SRV-ED-KOM-VISE-MJESTA (Ductus#2063, ED-CIJELI D56): one comment in several
// places. The teacher of the work adds a further place (a text anchor) to a
// thread a teacher opened ("Dodaj ovo mjesto"); the list of comments gives the
// places as also. A route of its own, beside the actions of comments, because
// a new action would change that route's existing schemas (contracts:breaking).
// Database: collaboration.add_comment_thread_place (20261221520000).
export const commentPlacePost = defineRoute({
  id: "collaboration.comment-place.post",
  method: "POST",
  path: "/api/v1/comment-places",
  inventory: "app/api/comment-places/route.ts",
  access: "course_teacher",
  summary:
    "The teacher of the work adds a further place to a comment thread a teacher opened (D56). Body {anchor, documentId, threadId}, exactly those keys, at most 16 KiB; the anchor is a text anchor as for a new thread and must select its quote exactly in the current text of the work (422 when the hints do not span the quote, 409 when the text is not there). Answers 204; the list of comments then shows the place in also. The student who owns the work is 403; anybody else, a thread of another work and a thread that does not exist are 404; a resolved thread, a general comment, a thread a student opened, a draft, a place the thread holds already and a twenty-first place are 409.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 16 * 1024,
    body: closed({ anchor: TextAnchor, documentId: WorkId, threadId: Id }),
  },
  responses: [{ status: 204, description: "the place is added to the thread" }],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

// OC-22: a teacher links a comment thread to one criterion of the assignment's
// rubric. A route of its own, because a new field of a comment body would
// change that route's existing schemas (contracts:breaking). Database:
// collaboration.set_comment_thread_criterion (20270102030000).
export const commentCriterionPost = defineRoute({
  id: "collaboration.comment-criterion.post",
  method: "POST",
  path: "/api/v1/comment-criteria",
  inventory: "app/api/comment-criteria/route.ts",
  access: "course_teacher",
  summary:
    "The teacher of the work links a comment thread a teacher opened, or a draft of their own, to one criterion of the assignment's rubric in force, or removes the link (OC-22). Body {criterion, documentId, threadId}, exactly those keys, at most 2 KiB; criterion is {rubricVersion, criterionId}, or null to remove the link, and replaces the one the thread had. Answers 204; the lists of comments and of drafts then show it. It writes no level, points or grade, and nothing of the submitted work. The student who owns the work and a teacher who does not read the rubric are 403; anybody else, a thread of another work, another teacher's draft and a thread that does not exist are 404; a criterion that is not in the version in force is 422; a resolved thread and a thread a student opened are 409.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 2 * 1024,
    body: closed({
      criterion: Type.Union([
        closed({ rubricVersion: RubricVersion, criterionId: CriterionId }),
        Type.Null(),
      ]),
      documentId: WorkId,
      threadId: Id,
    }),
  },
  responses: [{ status: 204, description: "the thread has the criterion, or none" }],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

// ED-OGL-18-MJESTO-SRV: the field "Mjesto" of a teacher's new comment. The
// whole work and a marked text are create of collaboration.comments.post
// (anchor null, or a text anchor); this route takes the title of the work and
// one whole node of the text. A route of its own, because a new body or a new
// shape of anchor would change that route's existing schemas
// (contracts:breaking). Database: collaboration.create_placed_comment
// (20261227280000).
export const placedCommentPost = defineRoute({
  id: "collaboration.placed-comment.post",
  method: "POST",
  path: "/api/v1/placed-comments",
  inventory: "app/api/placed-comments/route.ts",
  access: "course_teacher",
  summary:
    "The teacher of the work opens a published comment on the title of the work or on one whole node of its text (a paragraph or an object). Body {body, documentId, place, revision} and an optional kind, exactly those keys, at most 16 KiB; body, revision and kind as for create of collaboration.comments.post. place is {type: title, quote} or {type: node, nodeId, quote}, and quote is what the teacher sees there: for the title the title the student gave the work, or the assignment's while there is none; for a node the first 500 code points of its text: the characters of a text block (citations, footnotes and other atoms add none), the paragraphs of a box joined by a newline, the source of a formula, the title of a table or an image, empty when there is none. A place that does not read so in the work now, a node that is not in the text, a page break and a work without text are 409 and nothing is written. The header ductus-shown-state is taken as by create. Answers 200 {id}, the thread's id; the list of comments then shows place, with anchor null. The student who owns the work, anybody else and a work that does not exist are 403.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 16 * 1024,
    body: closed({
      body: CommentBody,
      documentId: WorkId,
      kind: Type.Optional(TeacherCommentKind),
      place: CommentPlace,
      requestKey: RequestKeyWithConflict,
      revision: Revision,
    }),
  },
  responses: [{ status: 200, description: "the new thread's id", body: closed({ id: Id }) }],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(403, "forbidden"),
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

// NF-N-SKUPNO-SRV (Ductus#2064): the teacher of an assignment publishes every draft comment of its
// own on several works of it. Each work is published by the command of work.comments.publish.post
// (collaboration.publish_comments): all drafts of one work at one instant. The whole request is one
// transaction: a work of another assignment, or one the caller is not the teacher of, refuses the
// whole request (404) and nothing is published. A work with no draft of the caller is skipped with
// its reason, never silently. The choice is the teacher's alone (PRODUCT §5.2).

/** The most works of one request. */
export const COMMENTS_PUBLISH_MAX = 200;
/** Why nothing was published on a work of the request. */
export const COMMENTS_PUBLISH_SKIP_REASONS = ["no_drafts"] as const;

export const teacherCommentsPublishPost = defineRoute({
  id: "teacher.comments-publish.post",
  method: "POST",
  path: "/api/v1/teacher/assignments/{assignmentId}/comments-publish",
  inventory: "app/api/teacher/assignments/[assignmentId]/comments-publish/route.ts",
  access: "course_teacher",
  summary: `The teacher of the assignment gives every own draft comment on the works it names (1 to ${COMMENTS_PUBLISH_MAX} distinct document ids of the assignment's works) to their students, each work as by work.comments.publish.post (D-51). items follow the order of documentIds: published, with the number of comments, or skipped with reason no_drafts. A work of another assignment, one the caller is not the teacher of, an unknown or a malformed id refuses the whole request with 404 and nothing is published. The same requestKey with the same body answers the same items without publishing again; with another body it is 409. A repeated id or invalid input is 422. Success follows the database commit.`,
  request: {
    params: closed({ assignmentId: Id }),
    contentType: "application/json",
    maxBodyBytes: 96 * 1024,
    body: closed({
      requestKey: Id,
      documentIds: Type.Array(WorkId, { minItems: 1, maxItems: COMMENTS_PUBLISH_MAX }),
      expectedSubmissionIds: Type.Optional(
        Type.Array(ShownSubmissionId, {
          minItems: 1,
          maxItems: COMMENTS_PUBLISH_MAX,
          description:
            "ARH-C1: for each of documentIds, in the same order and number, the live submission the teacher was shown, null when they were shown none. Another number of them is 422. One work with another submission is 409 conflict for the whole request and nothing is published. Without the field nothing is compared.",
        }),
      ),
    }),
  },
  responses: [
    {
      status: 200,
      description: "one item per work, in the order of documentIds",
      body: closed({
        items: Type.Array(
          Type.Union([
            closed({
              documentId: Type.String(),
              outcome: Type.Literal("published"),
              published: Type.Integer({ minimum: 1, maximum: 100_000 }),
            }),
            closed({
              documentId: Type.String(),
              outcome: Type.Literal("skipped"),
              reason: literals(COMMENTS_PUBLISH_SKIP_REASONS),
            }),
          ]),
          { minItems: 1, maxItems: COMMENTS_PUBLISH_MAX },
        ),
      }),
      headers: ["cache-control"],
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

export const collaborationRoutes = [
  commentsPost,
  revisionRequestsPost,
  revisionSendPost,
  commentConfirmationPost,
  commentCriterionPost,
  commentPlacePost,
  placedCommentPost,
  teacherCommentsPublishPost,
] as const;
