import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { RequestKeyWithoutConflict } from "./request-key.ts";
import { MUTATION_GUARD } from "./shared.ts";

// SRV-9A (Ductus#2028, wave 9 "Zapis procesa"): the versions of one work, for
// its owner and the teacher of its assignment, the same list for both
// (Ductus docs/PRODUCT.md §5 rules 5 and 7; N-11 in Ductus
// docs/design/ductura/m7-reference-b). A version is a saved point of the
// document (checkpoint) or the submission. The list names no text, hash,
// submission id or exact time: a revision and a whole minute (D-24), and for
// the submission whether it came after the deadline; no size of change, no
// mark, no colour. The checkpoints end at the submitted revision, as in the
// replay. Read through app.read_work_versions (server/database/work-versions);
// a teacher's read writes the access log.
//
// INT-21 C: a checkpoint that restored the text of an earlier revision names
// that revision (restoredFromRevision), for the owner and the teacher alike.
// The student who owns the work records it through work.restore.post
// (app.record_revision_restore, 20261214100000, 20261223880000): the client
// names the source revision and may name an exact later target. The exact
// path requires that target's own signed receipt and the same committed text;
// without a target, the server keeps the legacy lowest-later-unrecorded match.
//
// SRV-ED-VERZIJA-TOCKA (B74, ED-CIJELI "Spremi točku"): the student who owns
// the work names its current saved revision (work.checkpoints.post,
// app.record_revision_point, 20261221430000). The client sends only the name;
// the server takes the revision the work is at, never one the client names,
// and keeps one name per revision (append-only). The versions list shows the
// name on that checkpoint (name), for the owner and the teacher alike.

const CODE_POINT = "[\\uD800-\\uDBFF][\\uDC00-\\uDFFF]";
/** isDocumentId: 1 to 256 code points, trimmed, no control character (as live.ts). */
export const WorkId = Type.String({
  pattern: `^(?!\\s)(?:${CODE_POINT}|[^\\u0000-\\u001f\\u007f-\\u009f\\uD800-\\uDFFF]){1,256}(?<!\\s)(?![\\s\\S])`,
});
const Revision = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
/** A whole UTC minute (D-24). */
const Minute = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:00\\.000Z$" });

/** The most versions in one page (WORK_VERSIONS_PAGE_SIZE of the database port). */
const PAGE_SIZE = 200;

/**
 * The name of a saved point: 1 to 80 code points, no control character, no
 * bidi control or isolate and no space at either end (the editor trims it).
 * NFC too, which a pattern cannot say: the server refuses another form (422),
 * as the table's check does. The student's own words.
 */
export const POINT_NAME_MAX = 80;
const PointName = Type.String({
  pattern: `^(?!\\s)(?:${CODE_POINT}|[^\\u0000-\\u001f\\u007f-\\u009f\\u202a-\\u202e\\u2066-\\u2069\\uD800-\\uDFFF]){1,${POINT_NAME_MAX}}(?<!\\s)(?![\\s\\S])`,
});

const Checkpoint = closed({
  kind: Type.Literal("checkpoint"),
  revision: Revision,
  savedMinute: Minute,
  /** The earlier revision whose text this checkpoint restored; absent when it restored none. */
  restoredFromRevision: Type.Optional(Revision),
  /** The name the student gave this saved point (work.checkpoints.post); absent when none. */
  name: Type.Optional(PointName),
});
const Submission = closed({
  kind: Type.Literal("submission"),
  revision: Revision,
  /** The minute the student asked to submit. */
  savedMinute: Minute,
  afterDeadline: Type.Boolean(),
});

export const workVersionsGet = defineRoute({
  id: "work.versions.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/versions",
  inventory: "app/api/works/[documentId]/versions/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "One page of the versions of a work, newest first (revision descending, the submission before the checkpoint of its revision), at most 200: the saved points of the document up to the submitted revision and the submission. The same list for the owner and the teacher of the assignment; a teacher's read writes the access log. beforeRevision, from nextBeforeRevision of the previous page, asks for the versions below that revision; a revision is never split across two pages. Another's, an unknown or a malformed work returns 404.",
  request: {
    params: closed({ documentId: WorkId }),
    query: closed({
      beforeRevision: Type.Optional(Type.String({ pattern: "^[1-9][0-9]{0,15}$" })),
    }),
  },
  responses: [
    {
      status: 200,
      description: "one page of versions, possibly empty",
      body: closed({
        versions: Type.Array(Type.Union([Submission, Checkpoint]), {
          maxItems: PAGE_SIZE,
        }),
        /** The beforeRevision of the next page, or null on the last one. */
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

/** ARH-S8c: as Submission; both are null while the names are hidden from the caller. */
const SubmissionSecond = closed({
  kind: Type.Literal("submission"),
  revision: Revision,
  savedMinute: Type.Union([Minute, Type.Null()]),
  afterDeadline: Type.Union([Type.Boolean(), Type.Null()]),
});

export const workVersionsSecondGet = defineRoute({
  id: "work.versions-second.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/versions-v2",
  inventory: "app/api/works/[documentId]/versions-v2/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "One page of the versions of a work, newest first (revision descending, the submission before the checkpoint of its revision), at most 200: the saved points of the document up to the submitted revision and the submission. The same list for the owner and the teacher of the assignment; a teacher's read writes the access log. beforeRevision, from nextBeforeRevision of the previous page, asks for the versions below that revision; a revision is never split across two pages. Another's, an unknown or a malformed work returns 404. While the names of the assignment are hidden from the teacher, savedMinute and afterDeadline of the submission are null.",
  request: {
    params: closed({ documentId: WorkId }),
    query: closed({
      beforeRevision: Type.Optional(Type.String({ pattern: "^[1-9][0-9]{0,15}$" })),
    }),
  },
  responses: [
    {
      status: 200,
      description: "one page of versions, possibly empty",
      body: closed({
        versions: Type.Array(Type.Union([SubmissionSecond, Checkpoint]), {
          maxItems: PAGE_SIZE,
        }),
        /** The beforeRevision of the next page, or null on the last one. */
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

/** The last revision a restore can come from: a later revision must still fit below 2^53. */
export const RESTORE_MAX_FROM_REVISION = Number.MAX_SAFE_INTEGER - 1;

export const workRestorePost = defineRoute({
  id: "work.restore.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/restores",
  inventory: "app/api/works/[documentId]/restores/route.ts",
  access: "student_owner",
  summary:
    "The student who owns the work records that it restored the text of an earlier revision, exactly {fromRevision}. The server records it against the lowest later revision of the same student whose committed text is that of fromRevision and that has no record yet; the client never names that revision. Answers 200 {outcome, revision} with the revision the record is against: recorded (the revision just recorded) or already_recorded (the restore of fromRevision was recorded before and no later revision is left to record; the latest revision recorded as its restore), or 200 {outcome} with no_matching_revision (no such later revision is saved, as when the student typed before the save; nothing is recorded). A client confirms the restore only when that revision is the one it saved. A body that is not exactly this is 422. Anyone but the owner of the work, an unknown and a malformed work get 404.",
  description:
    "The summary describes legacy requests with {fromRevision}. API 1.356.0 also accepts an optional exact target {fromRevision, revision}. With revision, the server requires a later committed revision of the same work, institution and student, exactly the source revision's content hash, and that target revision's own signed receipt. A signed historical target remains eligible after the head advances; a receipt of another revision, even with equal content, cannot authorize it. While the target receipt is pending_signature, or the target is missing, has different bytes or carries a different restore annotation, the answer is 200 {outcome: no_matching_revision} and nothing is recorded. Success records only the exact target; retrying the same pair returns already_recorded without consuming another matching revision. Without revision, the legacy behavior is unchanged: record the lowest later unrecorded revision with the source text, or, when none remains, return the latest already recorded restore of fromRevision; without either match return no_matching_revision. Answers 200 {outcome, revision} for recorded or already_recorded. The client confirms only the revision its verified receipt names. An invalid body or invalid or nonincreasing revisions are 422. Anyone but the owner, an unknown and a malformed work get 404.",
  request: {
    params: closed({ documentId: WorkId }),
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: closed({
      fromRevision: Type.Integer({ minimum: 1, maximum: RESTORE_MAX_FROM_REVISION }),
      revision: Type.Optional(Type.Integer({ minimum: 2, maximum: Number.MAX_SAFE_INTEGER })),
    }),
  },
  responses: [
    {
      status: 200,
      description: "whether the restore was recorded",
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

export const workCheckpointsPost = defineRoute({
  id: "work.checkpoints.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/checkpoints",
  inventory: "app/api/works/[documentId]/checkpoints/route.ts",
  access: "student_owner",
  summary:
    "The student who owns the work names the revision the work is saved at now (the editor's save point): the body is exactly {name}, 1 to 80 code points, NFC, without a control character, a bidi control or a space at either end. The server takes the current revision of the work, never one the client names, and keeps one name per revision; a name is never changed. Answers 200 {outcome, revision}: saved (the name is kept against that revision) or already_saved (that revision already has a name, which stays; a retry reads this), or 200 {outcome} with no_saved_revision (nothing is saved yet; nothing is kept). The name shows on that checkpoint in work.versions.get, for the owner and the teacher of the assignment. A body that is not exactly this is 422. Anyone but the owner of the work, an unknown and a malformed work get 404.",
  description:
    "The body can additionally include expectedRevision, a precondition on the current revision, never a choice of historical revision. A different or absent saved revision is 422 invalid_input and no name is kept. This condition cannot be combined with requestKey. Alternatively the body takes an optional requestKey (ARH-S9b). A retry with the same requestKey answers as the first request did, with the revision it named, and names no later one; the key with another name is 422 invalid_input. A retry without a requestKey reads already_saved, as the summary says.",
  request: {
    params: closed({ documentId: WorkId }),
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: closed({
      name: PointName,
      requestKey: RequestKeyWithoutConflict,
      expectedRevision: Type.Optional(Revision),
    }),
  },
  responses: [
    {
      status: 200,
      description: "whether the name was kept",
      body: Type.Union([
        closed({
          outcome: Type.Union([Type.Literal("saved"), Type.Literal("already_saved")]),
          revision: Revision,
        }),
        closed({ outcome: Type.Literal("no_saved_revision") }),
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

export const versionsRoutes = [
  workVersionsGet,
  workVersionsSecondGet,
  workRestorePost,
  workCheckpointsPost,
] as const;
