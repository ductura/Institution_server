import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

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
// (app.record_revision_restore, 20261214100000): the client names only the
// revision it restored from; the server finds the later revision of the same
// student with the same committed text and never trusts a revision the client
// names for itself.
//
// SRV-ED-VERZIJA-TOCKA (B74, ED-CIJELI "Spremi točku"): the student who owns
// the work names its current saved revision (work.checkpoints.post,
// app.record_revision_point, 20261221390000). The client sends only the name;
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
 * The name of a saved point: 1 to 80 code points in NFC, no control character,
 * no bidi embedding, override or isolate (U+202A-U+202E, U+2066-U+2069) and no
 * space at either end (the editor trims it). The student's own words, which the
 * teacher also reads. NFC is checked by the server (a pattern cannot say it).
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
  request: {
    params: closed({ documentId: WorkId }),
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: closed({
      fromRevision: Type.Integer({ minimum: 1, maximum: RESTORE_MAX_FROM_REVISION }),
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
    "The student who owns the work names the revision the work is saved at now (the editor's save point): the body is exactly {name}, 1 to 80 code points in NFC without a control character, a bidi embedding, override or isolate, or a space at either end. The server takes the current revision of the work, never one the client names, and keeps one name per revision; a name is never changed. Answers 200 {outcome, revision}: saved (the name is kept against that revision) or already_saved (that revision already has a name, which stays; a retry reads this), or 200 {outcome} with no_saved_revision (nothing is saved yet; nothing is kept). The name shows on that checkpoint in work.versions.get, for the owner and the teacher of the assignment. A body that is not exactly this is 422. Anyone but the owner of the work, an unknown and a malformed work get 404.",
  request: {
    params: closed({ documentId: WorkId }),
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: closed({ name: PointName }),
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

export const versionsRoutes = [workVersionsGet, workRestorePost, workCheckpointsPost] as const;
