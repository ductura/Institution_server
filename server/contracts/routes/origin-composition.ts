import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { SegmentRef } from "./assistant-match.ts";
import { WorkId } from "./collaboration.ts";
import { RequestKeyWithoutConflict } from "./request-key.ts";
import { MUTATION_GUARD } from "./shared.ts";

// SRV-0910 (Ductus#2052; P-1, rules 1 and 8, C-6): the composition of a work by
// the kind of origin of its changes, as a share per kind of a closed list. The
// answer is the same for the student who owns the work and for its readers
// (the teacher of the course, the teacher of the seminar group, the mentor): it
// has no parameter that could make two answers differ. It holds shares of
// characters per kind and nothing else: no key, no speed, no average, no
// profile, no comparison. A share says where text came from, never who wrote it
// (the client shows "Ovo nije dokaz autorstva" beside it). Database:
// app.work_origin_composition (20261213100300).

/** The closed list of the kinds of origin, in the order of the answer. */
export const ORIGIN_KINDS = [
  "typed",
  "assistant_inserted",
  "assistant_match",
  "imported_file",
  "pasted_known",
  "pasted_unknown",
] as const;
export type OriginKind = (typeof ORIGIN_KINDS)[number];

// NF-NAS-6-SRV (Ductus#2064; Daniel 8 Dec 2026, "Zadrži ih s osnovicom"): beside
// each share, the characters of the changes of that kind and their number, and
// the basis the shares are computed from: all the changes recorded in the work
// (the sum of the characters and of the changes of all kinds), not the text of
// a revision. round(100 * characters / basis.characters, 1) is always percent.
// The fields are optional only because a new required field breaks API v1
// clients; the server always sends them. Nothing is summed across kinds into a
// share of the assistant (D-260).

/** A count of characters or of changes, a whole number. */
const Count = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });

const Part = closed({
  kind: Type.Union(ORIGIN_KINDS.map((kind) => Type.Literal(kind))),
  /** Share of the characters of the work, 0 to 100, one decimal. */
  percent: Type.Number({ minimum: 0, maximum: 100 }),
  /** The characters of the recorded changes of this kind. */
  characters: Type.Optional(Count),
  /** The number of recorded changes of this kind. */
  changes: Type.Optional(Count),
});

/** The basis of the shares: all the changes recorded in the work. */
const Basis = closed({ characters: Count, changes: Count });

export const originCompositionGet = defineRoute({
  id: "work.origin-composition.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/origin-composition",
  inventory: "app/api/works/[documentId]/origin-composition/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "The share of the characters of a work per kind of origin (typed, assistant_inserted, assistant_match, imported_file, pasted_known, pasted_unknown), always all six in this order, all 0 while nothing is recorded. The same answer for the student who owns the work and for its readers. It is a record of where text came from, not of who wrote it. Another's, an unknown or a malformed work returns 404.",
  description:
    "Since API 1.252.0 (NF-NAS-6-SRV) each part also carries the characters and the number of the recorded changes of its kind, and basis the characters and changes of all the changes recorded in the work, the basis every share is computed from (not the text of a revision): percent is always round(100 * characters / basis.characters, 1), 0 while the basis is 0.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description: "the share per kind and its basis",
      body: closed({
        parts: Type.Array(Part, { minItems: 6, maxItems: 6 }),
        basis: Type.Optional(Basis),
      }),
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

// SRV-KARTA-RASPON (Ductus#2055; P-1, NF-5 PG-2): where in a revision each kind
// of origin stands, so that the map of origin can mark it per paragraph. The
// same kinds as the composition; a range of code points of one block of the
// revision (start inclusive, end exclusive, as textBlocksOf counts them). A
// range recorded with the segmentRef of work.assistant-match.post carries it, so
// a finding resolves to its ranges. The ranges are those of the latest recorded
// revision at or below the one asked; the answer names that revision. Like the
// composition: the same answer for the owner and the readers, no text, no key,
// no time, no measure, and nothing about who typed. Database:
// app.work_origin_segments (20261218100000).

/** The most ranges of one revision. */
export const ORIGIN_SEGMENTS_MAX = 10_000;
/** The end of a range, in code points of a block (exclusive). */
export const ORIGIN_SEGMENT_END_MAX = 10_000_000;

// ORIG-VRSTA-SRV (Daniel 9 Dec 2026): a range may mark text whose source was not
// confirmed as typing, a paste, an import or the assistant: kind pasted_unknown
// with unknownInput true, nothing else. A new optional field and not a seventh
// kind, so a client that knows only the six kinds reads such a range as an
// unexplained paste and never as typed (contracts:breaking). The database keeps
// it as the kind unknown_input of evidence.origin_segment. Only ranges carry it:
// the composition and the thresholds count evidence.origin_change, never ranges.

/** Marks a pasted_unknown range whose source was not confirmed (since API 1.257.0). */
const UnknownInput = Type.Optional(
  Type.Literal(true, {
    description:
      "Since API 1.257.0: true marks a range of kind pasted_unknown whose source was not confirmed as typing, a paste, an import or the assistant; absent otherwise. Only with kind pasted_unknown and without changeId, otherwise 422.",
  }),
);

// ED-POB-37 (since API 1.503.0): a range may belong to a note (footnote) of the
// block. The note has no id, and a snapshot belongs to one revision, so its place
// among the notes of the block names it. The server accepts and answers it only
// once the operator turns it on (ORIGIN_SEGMENT_NOTES), which waits for a
// published web that reads the new fields: a client checks answers closed.

/** The highest place of a note among the notes of its block. */
export const ORIGIN_SEGMENT_NOTE_MAX = 999_999;

const NoteAnswered = Type.Optional(
  Type.Integer({
    minimum: 0,
    maximum: ORIGIN_SEGMENT_NOTE_MAX,
    description:
      "Since API 1.503.0: the range stands in the text of a note (footnote) of the block, start and end counted in that text; the value is the place of the note among the notes of the block in this revision, from 0, other atoms not counted. Absent: the block's own text. Sent only while the server has ranges of notes turned on.",
  }),
);
const NoteSent = Type.Optional(
  Type.Integer({
    minimum: 0,
    maximum: ORIGIN_SEGMENT_NOTE_MAX,
    description:
      "Since API 1.503.0: the place of the note (footnote) of the block the range stands in, among the notes of the block in this revision, from 0, other atoms not counted; start and end then count the code points of the note's text. Ranges overlap only within one text, the block's own or one note's. Absent: the block's own text. 422 while the server does not have ranges of notes turned on.",
  }),
);

/** A block of the document: its node id (isNodeId). */
const BlockId = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
});
const SegmentRevision = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });

const Segment = closed({
  blockId: BlockId,
  /** The first code point of the range in the block's text. */
  start: Type.Integer({ minimum: 0, maximum: ORIGIN_SEGMENT_END_MAX - 1 }),
  /** The code point after the last one of the range (exclusive), above start. */
  end: Type.Integer({ minimum: 1, maximum: ORIGIN_SEGMENT_END_MAX }),
  kind: Type.Union(ORIGIN_KINDS.map((kind) => Type.Literal(kind))),
  /** The segmentRef of work.assistant-match.post for this text, or null. */
  segmentRef: Type.Union([SegmentRef, Type.Null()]),
  unknownInput: UnknownInput,
  note: NoteAnswered,
});

// PODRIJETLO-LEKTA-SRV (since API 1.374.0): with the ranges of a revision the
// owner may record the Lekta changes that stand in it, each the range of code
// points of a block where Lekta's text now stands (in the unit of the ranges)
// and the text Lekta replaced there, verbatim. The Lab's withoutLekta
// (ductura/Lab shared/paste-sign.ts, LektaEdit) undoes them before it measures
// how much of a paste the student reworked. An empty range is a deletion by
// Lekta (before is then not empty); an empty before is an insertion. Changes of
// one block do not overlap. Optional on both routes, so a client that does not
// know them is unchanged. Database: evidence.lekta_edit (20261224500000).

/** The most Lekta changes of one revision. */
export const LEKTA_EDITS_MAX = 10_000;
/** The longest text one Lekta change replaced, in UTF-16 code units. */
export const LEKTA_EDIT_BEFORE_MAX = 2000;

const LektaEdit = closed({
  blockId: BlockId,
  /** The first code point of Lekta's text in the block's text of the revision. */
  start: Type.Integer({ minimum: 0, maximum: ORIGIN_SEGMENT_END_MAX }),
  /** The code point after Lekta's text (exclusive), at or above start. */
  end: Type.Integer({ minimum: 0, maximum: ORIGIN_SEGMENT_END_MAX }),
  /** The text Lekta replaced, verbatim; no control character but a line break or tab. */
  before: Type.String({ maxLength: LEKTA_EDIT_BEFORE_MAX }),
});

export const originSegmentsGet = defineRoute({
  id: "work.origin-segments.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/origin-segments",
  inventory: "app/api/works/[documentId]/origin-segments/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "The ranges of origin of one revision of a work, in the order recorded: the block (its node id), the range of code points of the block's text (start inclusive, end exclusive), the kind from the same closed list as work.origin-composition.get, and the segmentRef of work.assistant-match.post when the range was recorded with one (null otherwise), so a finding of the match resolves to its ranges. The ranges are those of the latest recorded revision at or below ?revision (the latest of all without it); revision names it, null with no ranges while none is recorded. A paste explained later reads pasted_known. The same answer for the student who owns the work and for its readers. It says where text came from, not who wrote it. A revision that is not a whole number up to 2^53-1 is 422. Another's, an unknown or a malformed work returns 404.",
  request: {
    params: closed({ documentId: WorkId }),
    query: closed({
      revision: Type.Optional(Type.String({ pattern: "^(?:0|[1-9][0-9]{0,15})$" })),
    }),
  },
  responses: [
    {
      status: 200,
      description: "the ranges of the revision, possibly none",
      body: closed({
        revision: Type.Union([SegmentRevision, Type.Null()]),
        segments: Type.Array(Segment, { maxItems: ORIGIN_SEGMENTS_MAX }),
        lektaEdits: Type.Optional(
          Type.Array(LektaEdit, {
            maxItems: LEKTA_EDITS_MAX,
            description:
              "Since API 1.374.0, always sent by this server: the Lekta changes recorded with the ranges of the revision answered, in the order recorded; empty when none (or no revision).",
          }),
        ),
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

// SRV-KARTA-RASPON-RUTA (Ductus#2055, variant A): the student who owns the work
// records the ranges of a revision they saved, once; the readers only read them
// through work.origin-segments.get. Database: app.work_origin_segments_record
// (20261218100000), which checks the revision, ownership and every range again.

/** The largest body of a write of ranges. */
export const ORIGIN_SEGMENTS_MAX_BODY_BYTES = 2 * 1024 * 1024;

const SegmentInput = closed({
  blockId: BlockId,
  start: Type.Integer({ minimum: 0, maximum: ORIGIN_SEGMENT_END_MAX - 1 }),
  end: Type.Integer({ minimum: 1, maximum: ORIGIN_SEGMENT_END_MAX }),
  kind: Type.Union(ORIGIN_KINDS.map((kind) => Type.Literal(kind))),
  segmentRef: Type.Optional(SegmentRef),
  unknownInput: UnknownInput,
  note: NoteSent,
  /** The origin change of this work the range comes from (same kind). */
  changeId: Type.Optional(
    Type.String({ pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$" }),
  ),
});

export const originSegmentsPost = defineRoute({
  id: "work.origin-segments.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/origin-segments",
  inventory: "app/api/works/[documentId]/origin-segments/route.ts",
  access: "student_owner",
  summary:
    "The student who owns the work records the ranges of origin of one revision they saved, exactly {revision, segments}: 1 to 10000 ranges, each {blockId, start, end, kind, segmentRef?, changeId?} as work.origin-segments.get reads them, end above start; pasted_known only with the changeId of an explained change of the same kind. Recorded once per revision and never rewritten: a second write of the same revision is 409. Answers 201 with the revision and the number of ranges recorded. A body that is not exactly this, a range that is empty or a revision the student did not save is 422. Anyone but the owner of the work (the teacher too) and an unknown or malformed work get 404. It says where text came from, not who wrote it.",
  request: {
    params: closed({ documentId: WorkId }),
    contentType: "application/json",
    maxBodyBytes: ORIGIN_SEGMENTS_MAX_BODY_BYTES,
    body: closed({
      revision: SegmentRevision,
      segments: Type.Array(SegmentInput, { minItems: 1, maxItems: ORIGIN_SEGMENTS_MAX }),
      lektaEdits: Type.Optional(
        Type.Array(LektaEdit, {
          maxItems: LEKTA_EDITS_MAX,
          description:
            "Since API 1.374.0: the Lekta changes standing in this revision, each {blockId, start, end, before}: the range of code points where Lekta's text stands (end at or above start; an empty range is a deletion, and then before is not empty) and the text Lekta replaced, verbatim, without a control character other than a line break or tab (a code block has them). Changes of one block do not overlap. Recorded with the ranges and never later; absent records none.",
        }),
      ),
    }),
  },
  responses: [
    {
      status: 201,
      description: "the ranges are recorded",
      body: closed({
        revision: SegmentRevision,
        recorded: Type.Integer({ minimum: 1, maximum: ORIGIN_SEGMENTS_MAX }),
      }),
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

// NF-ORIG-SEDMA-VRSTA (Ductus#2071, after F4): the seventh kind unknown_input
// in the composition and the thresholds, and the HTTP routes of the writers of
// SRV-0910 (app.work_origin_record, app.work_origin_explain). The six-kind
// routes above keep their promise ("always six kinds") byte for byte: there a
// change of kind unknown_input is counted as pasted_unknown, so a client that
// knows six kinds reads an unexplained paste and never typing, as the ranges do
// (ORIG-VRSTA-SRV). The second version answers seven kinds, unknown_input last,
// each counted on its own. A new route is a minor; a seventh member of a closed
// union of an existing route breaks v1 clients (contracts:breaking).
// docs/contracts/origin-composition-v2.md. Database: 20261223100000.

/** The closed list of the second version: the six kinds, then unknown_input. */
export const ORIGIN_KINDS_WITH_UNKNOWN = [...ORIGIN_KINDS, "unknown_input"] as const;
export type OriginKindWithUnknown = (typeof ORIGIN_KINDS_WITH_UNKNOWN)[number];

const PartWithUnknown = closed({
  kind: Type.Union(ORIGIN_KINDS_WITH_UNKNOWN.map((kind) => Type.Literal(kind))),
  /** Share of the characters of the work, 0 to 100, one decimal. */
  percent: Type.Number({ minimum: 0, maximum: 100 }),
  /** The characters of the recorded changes of this kind. */
  characters: Count,
  /** The number of recorded changes of this kind. */
  changes: Count,
});

export const originCompositionSecondGet = defineRoute({
  id: "work.origin-composition-second.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/origin-composition/v2",
  inventory: "app/api/works/[documentId]/origin-composition/v2/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "The share of the characters of a work per kind of origin, second version: typed, assistant_inserted, assistant_match, imported_file, pasted_known, pasted_unknown and unknown_input (text whose source was not confirmed as typing, a paste, an import or the assistant), always all seven in this order, each with the characters and the number of its recorded changes, and basis the characters and changes of all the changes recorded in the work. percent is round(100 * characters / basis.characters, 1), 0 while the basis is 0. work.origin-composition.get keeps six kinds and counts unknown_input as pasted_unknown. The same answer for the student who owns the work and for its readers. It is a record of where text came from, not of who wrote it. Another's, an unknown or a malformed work returns 404.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description: "the share per kind of the seven and its basis",
      body: closed({
        parts: Type.Array(PartWithUnknown, { minItems: 7, maxItems: 7 }),
        basis: Basis,
      }),
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

// ORIG-UPIS, OU-1a (attack plan Ductus#2106): the shares of a work from the
// ranges recorded with its revisions (work.origin-segments.post), which the
// editor records with every save; the two compositions above count the changes of
// work.origin-changes.post, which it never sends, and stay as they are. The
// answer is of one revision and says which, how far the ranges cover its text
// and that they were not compared with the signed record, so a share is never
// read as more than what was recorded. docs/contracts/origin-shares-v1.md.
// Database: app.work_origin_shares (20261227850000).

/** How far the ranges cover the text of the revision shown. */
export const ORIGIN_SHARE_STATES = [
  "none",
  "shared_work",
  "mismatch",
  "older_revision",
  "unknown_length",
  "partial",
  "complete",
] as const;
export type OriginShareState = (typeof ORIGIN_SHARE_STATES)[number];

export const originSharesGet = defineRoute({
  id: "work.origin-shares.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/origin-shares",
  inventory: "app/api/works/[documentId]/origin-shares/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "The share of each kind of origin in the text of one revision of a work, from the ranges of work.origin-segments.get: always the seven kinds in the order of work.origin-composition-second.get, each with its code points and percent, which is round(100 * characters / basisCharacters, 1), 0 while the basis is 0. shownRevision is ?revision, without it the submitted revision while a submission of this work is in force, otherwise the latest one; revision is the recorded revision at or below it that the ranges belong to. The same answer for the student who owns the work and for its readers. It says where text came from, not who wrote it. A revision the work does not have or a malformed query is 422. Another's, an unknown or a malformed work returns 404.",
  description:
    "state says how the shares may be read. complete: every character of the text shown has a range. partial: some has none, and basisCharacters is still the whole text, so the percents do not add up to 100. older_revision: the ranges belong to an earlier revision than the one shown. unknown_length: the length of the text was not recorded. In these two basisCharacters is only the recorded text, so the coverage is not known and the shares must not be shown as those of the text. mismatch: a range stands outside the text of its revision. shared_work: another member of the team wrote in this revision or before it, and a range does not say which member wrote the block; revision is null, though work.origin-segments.get still answers the ranges the student recorded. none: nothing is recorded. In these three every share and basisCharacters are 0, which means no data and never a share of 0. textCharacters is the length of the text of the revision shown, null while it is not known. A share from here is never shown next to a threshold, a flag or a class average of the routes that count work.origin-changes.post: those do not read the ranges, so there in_line and a basis of 0 do not mean that anything was checked. comparedWithSignedRecord is false: the ranges are what the editor recorded and the server has not compared them with the signed record of the work.",
  request: {
    params: closed({ documentId: WorkId }),
    query: closed({
      revision: Type.Optional(Type.String({ pattern: "^(?:0|[1-9][0-9]{0,15})$" })),
    }),
  },
  responses: [
    {
      status: 200,
      description: "the shares of the revision and how far they cover its text",
      body: closed({
        shownRevision: SegmentRevision,
        revision: Type.Union([SegmentRevision, Type.Null()]),
        state: Type.Union(ORIGIN_SHARE_STATES.map((state) => Type.Literal(state))),
        basisCharacters: Count,
        textCharacters: Type.Union([Count, Type.Null()]),
        parts: Type.Array(
          closed({
            kind: Type.Union(ORIGIN_KINDS_WITH_UNKNOWN.map((kind) => Type.Literal(kind))),
            percent: Type.Number({ minimum: 0, maximum: 100 }),
            characters: Count,
          }),
          { minItems: 7, maxItems: 7 },
        ),
        comparedWithSignedRecord: Type.Boolean(),
        countVersion: Type.Optional(
          Type.Union([Type.Literal(1), Type.Literal(2)], {
            description:
              "Since API 1.503.0: how the text of revision was counted. 1: the text of the blocks alone; the notes (footnotes) are in no number of this answer, which is how it was recorded then and says nothing about the student. 2: the text of the notes counts as that of the blocks, in characters and in textCharacters. The basis differs, so shares of 1 and of 2 are never compared or shown as a change. Always sent with 2; with 1 only while the server has ranges of notes turned on. Absent while revision is null.",
          }),
        ),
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

/** The largest body of a write of an origin change or of its explanation. */
export const ORIGIN_CHANGE_MAX_BODY_BYTES = 1024;
/** The most characters of one origin change (evidence.origin_change). */
export const ORIGIN_CHANGE_CHARACTERS_MAX = 10_000_000;

/** The kinds a change is recorded with: a paste becomes pasted_known only by its explanation. */
const RecordedKind = Type.Union(
  ORIGIN_KINDS_WITH_UNKNOWN.filter((kind) => kind !== "pasted_known").map((kind) =>
    Type.Literal(kind),
  ),
);
const ChangeId = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});

export const originChangesPost = defineRoute({
  id: "work.origin-changes.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/origin-changes",
  inventory: "app/api/works/[documentId]/origin-changes/route.ts",
  access: "student_owner",
  summary:
    "The student who owns the work records one change of origin, exactly {kind, characters}: kind one of typed, assistant_inserted, assistant_match, imported_file, pasted_unknown and unknown_input (pasted_known only through work.origin-change-explanation.post), characters a whole number from 1 to 10000000. Every change is a new record, never rewritten. Answers 201 with the changeId, which work.origin-segments.post links a range to. A body that is not exactly this is 422. Anyone but the owner of the work (the teacher too) and an unknown or malformed work get 404. It says where text came from, not who wrote it.",
  request: {
    params: closed({ documentId: WorkId }),
    contentType: "application/json",
    maxBodyBytes: ORIGIN_CHANGE_MAX_BODY_BYTES,
    body: closed({
      kind: RecordedKind,
      characters: Type.Integer({ minimum: 1, maximum: ORIGIN_CHANGE_CHARACTERS_MAX }),
      requestKey: RequestKeyWithoutConflict,
    }),
  },
  responses: [
    { status: 201, description: "the change is recorded", body: closed({ changeId: ChangeId }) },
  ],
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

export const originChangeExplanationPost = defineRoute({
  id: "work.origin-change-explanation.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/origin-changes/explanation",
  inventory: "app/api/works/[documentId]/origin-changes/explanation/route.ts",
  access: "student_owner",
  summary:
    "The student who owns the work explains one recorded paste, exactly {changeId}: a change of kind pasted_unknown of this work becomes pasted_known and its original kind stays recorded. explained is false and nothing changes when the change is not an unexplained paste of this work (unknown, of another work, already explained or of another kind, unknown_input too); the answer does not say which. A body that is not exactly this is 422. Anyone but the owner of the work (the teacher too) and an unknown or malformed work get 404. It says where text came from, not who wrote it.",
  request: {
    params: closed({ documentId: WorkId }),
    contentType: "application/json",
    maxBodyBytes: ORIGIN_CHANGE_MAX_BODY_BYTES,
    body: closed({ changeId: ChangeId }),
  },
  responses: [
    {
      status: 200,
      description: "whether the paste is now explained",
      body: closed({ explained: Type.Boolean() }),
    },
  ],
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

export const originCompositionRoutes = [
  originCompositionGet,
  originSegmentsGet,
  originSegmentsPost,
  originCompositionSecondGet,
  originSharesGet,
  originChangesPost,
  originChangeExplanationPost,
] as const;
