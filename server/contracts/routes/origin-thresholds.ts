import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { WorkId } from "./collaboration.ts";
import { ORIGIN_KINDS, ORIGIN_KINDS_WITH_UNKNOWN } from "./origin-composition.ts";
import { MUTATION_GUARD } from "./shared.ts";

// SRV-1111 (Ductus#2052; P-1, rule 12): the thresholds of a faculty per kind of
// origin, and the comparison of a work with them. Database: 20261213100400
// (institution.origin_threshold, app.origin_thresholds_read,
// app.origin_thresholds_put, app.work_origin_threshold_status).
//
// There are NO default thresholds: a faculty that has written nothing has an
// empty list and nothing is compared. The comparison is a statement of
// conformity with the rules of the faculty ("u skladu / za pregled /
// prekoračeno"), never an assessment of a student: it answers one of three
// closed words per kind that has a threshold, and no ranking. It blocks
// nothing. The student sees the same answer as the teacher.
//
// NF-NAS-6-SRV (Ductus#2064; Daniel 8 Dec 2026: the student and the teacher both
// see X and Y): each entry also carries the share measured (X, the share the
// state is decided from) and the threshold of
// the faculty (Y), so the state always follows from the two: X <= Y is in_line.
// Optional only because a new required field breaks API v1 clients; the server
// always sends both.
//
// D-343, D-345 (Daniel 24 Dec 2026, attack plan Ductus#2093): a faculty holds no
// threshold for unknown_input, which a phone keyboard or the device's dictation
// give too, nor for typed, which would mark the student who wrote everything in
// Ductura. This holds in both versions. The closed lists keep their kinds, so an
// older client's request and answer stay valid; the summaries are kept word for
// word (a changed summary breaks clients in contracts:breaking) and the
// descriptions below supersede them.

// R-155 (Daniel 26 Dec 2026): a submitted work keeps the rules it was submitted
// under. `rules` says which rules the comparison follows, so the page never shows
// a rule of today as that of a submission. Optional only for API v1 clients; the
// server always sends it.
const At = Type.String({ format: "date-time", maxLength: 24 });
const Rules = Type.Union([
  /** Not submitted, or withdrawn: the thresholds in force now. */
  closed({ basis: Type.Literal("current") }),
  /** Submitted, also when returned for revision: the thresholds at that submission. */
  closed({
    basis: Type.Literal("submission"),
    submittedAt: At,
    /** The last change of the thresholds before the submission; null when none was ever set. */
    inForceSince: Type.Union([At, Type.Null()]),
    /** Whether the thresholds in force now are others. */
    changedSince: Type.Boolean(),
  }),
  /** Submitted before the server kept this, and not known: nothing is compared. */
  closed({ basis: Type.Literal("unknown"), submittedAt: At }),
]);
const RULES_TEXT =
  " Since API 1.478.0 (R-155) rules says which thresholds the comparison follows, the same for the student and the readers. current: the work is not submitted, or was withdrawn, and the thresholds in force now apply. submission: the thresholds that were in force when the student submitted, whatever the faculty changed later; inForceSince is their last change before the submission (null when none was ever set) and changedSince says whether those in force now are others. A work returned for revision keeps them until it is submitted again; the new submission takes those of its own moment. unknown: the thresholds at the submission are not known; the comparison is then empty and says nothing about conformity. An empty comparison under current or submission means that the faculty had no threshold.";

const Kind = Type.Union(ORIGIN_KINDS.map((kind) => Type.Literal(kind)));
const Strictness = Type.Union([Type.Literal("hard"), Type.Literal("soft")]);

/** One threshold: the kind, the share in percent (0 to 100) and how strictly it holds. */
const Threshold = closed({
  origin: Kind,
  thresholdPercent: Type.Number({ minimum: 0, maximum: 100 }),
  strictness: Strictness,
});

export const originThresholdsGet = defineRoute({
  id: "institution.origin-thresholds.get",
  method: "GET",
  path: "/api/v1/institution/origin-thresholds",
  inventory: "app/api/institution/origin-thresholds/route.ts",
  access: "institution_admin",
  summary:
    "The thresholds of the caller's institution per kind of origin, for an administrator of it: at most one per kind of the closed list, in the order of the list, an empty list while the faculty has written none (there are no defaults). No query: any query parameter is 422. A teacher, a student and an account without a confirmed administrator role are 403.",
  description:
    "Since D-345 (24 December 2026) no institution holds a threshold for typed: the list never names it, also when one was set before. The closed list of the answer keeps the six kinds only so that existing clients stay valid.",
  request: { query: Type.Object({}, { maxProperties: 0 }) },
  responses: [
    {
      status: 200,
      description: "the thresholds written so far",
      body: closed({ thresholds: Type.Array(Threshold, { maxItems: 6 }) }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

const OriginParam = closed({ origin: Kind });

export const originThresholdPut = defineRoute({
  id: "institution.origin-threshold.put",
  method: "PUT",
  path: "/api/v1/institution/origin-thresholds/{origin}",
  inventory: "app/api/institution/origin-thresholds/[origin]/route.ts",
  access: "institution_admin",
  summary:
    "An administrator of the institution sets the threshold of one kind of origin: exactly {thresholdPercent, strictness}, at most 1 KiB, sent as application/json. The kind comes from the path and is one of the closed list; the threshold is a whole percent, 0 to 100, and strictness is hard or soft. changed is false when the kind already held exactly this and nothing is recorded. A kind outside the list, a value outside these or a malformed body is 422. A teacher, a student and an account without a confirmed administrator role are 403. The institution, the author and the time come from the session and the database clock. The change is recorded in the audit trail in the same transaction. Success follows the database commit.",
  description:
    "Since D-345 (24 December 2026) typed holds no threshold: this request is 422 invalid_input for it, whatever the value and also when one was set before; nothing is written or recorded. A caller who may not write is still 403 first. The path keeps the six kinds only so that existing clients get this answer.",
  request: {
    params: OriginParam,
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: closed({
      thresholdPercent: Type.Integer({ minimum: 0, maximum: 100 }),
      strictness: Strictness,
    }),
  },
  responses: [
    {
      status: 200,
      description: "the threshold is set",
      body: closed({ changed: Type.Boolean() }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(403, "forbidden"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const originThresholdDelete = defineRoute({
  id: "institution.origin-threshold.delete",
  method: "DELETE",
  path: "/api/v1/institution/origin-thresholds/{origin}",
  inventory: "app/api/institution/origin-thresholds/[origin]/route.ts",
  access: "institution_admin",
  summary:
    "An administrator of the institution removes the threshold of one kind of origin; the kind has none from then on and nothing is compared for it. 204 also when the kind had none (nothing is recorded then). No body. A kind outside the closed list is 422. A teacher, a student and an account without a confirmed administrator role are 403. The removal is recorded in the audit trail in the same transaction.",
  description:
    "Since D-345 (24 December 2026) a threshold of typed set before does nothing, but it can still be removed here: 204, with the removal in the audit trail, and 204 without a record when there is none.",
  request: { params: OriginParam },
  responses: [{ status: 204, description: "the kind has no threshold" }],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const workOriginThresholdsGet = defineRoute({
  id: "work.origin-thresholds.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/origin-thresholds",
  inventory: "app/api/works/[documentId]/origin-thresholds/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "The comparison of a work with the thresholds of its faculty: one entry per kind that HAS a threshold, in the order of the closed list, each in_line (the share is at or below the threshold), for_review (above a soft threshold) or exceeded (above a hard threshold). An empty list while the faculty has no thresholds. It holds no share and no number; it is a statement of conformity with the rules of the faculty, not an assessment of the student, and it blocks nothing. The same answer for the student who owns the work and for its readers. Another's, an unknown or a malformed work returns 404.",
  // The summary is kept word for word (a changed summary breaks v1 clients in
  // contracts:breaking); the description supersedes its "no share and no number".
  description:
    "Since API 1.252.0 (NF-NAS-6-SRV) each entry also carries two numbers: measuredPercent (X), the share of the kind the state is decided from, and thresholdPercent (Y), the threshold of the faculty; in_line is always X <= Y. This supersedes the 'no share and no number' of the summary. Nothing is summed across kinds. Since D-345 (24 December 2026) typed is never compared, also when the institution set a threshold for it before; its share stays in work.origin-composition.get. Since D-343 (24 December 2026) the measuredPercent of pasted_unknown is its share without unknown_input, as in work.origin-thresholds-second.get, so it may be lower than the share of pasted_unknown in work.origin-composition.get, which still counts unknown_input there: no rule on pasting counts text that was not pasted." +
    RULES_TEXT,
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description: "the state per kind that has a threshold",
      body: closed({
        comparison: Type.Array(
          closed({
            origin: Kind,
            state: Type.Union([
              Type.Literal("in_line"),
              Type.Literal("for_review"),
              Type.Literal("exceeded"),
            ]),
            /** X: the share of the kind in the work, 0 to 100, one decimal. */
            measuredPercent: Type.Optional(Type.Number({ minimum: 0, maximum: 100 })),
            /** Y: the threshold of the faculty for the kind, 0 to 100. */
            thresholdPercent: Type.Optional(Type.Number({ minimum: 0, maximum: 100 })),
          }),
          { maxItems: 6 },
        ),
        rules: Type.Optional(Rules),
      }),
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

// NF-ORIG-SEDMA-VRSTA (Ductus#2071, after F4): the second version of the
// thresholds knows the seventh kind unknown_input (docs/contracts/
// origin-composition-v2.md). The faculty writes its threshold only through the
// second version; the first version never shows it (its list and its
// comparison keep the six kinds). Both versions compare each kind with the
// share of work.origin-composition-second.get. The path of the institution's
// list is -v2 (/origin-thresholds/v2 would collide with /{origin}).
//

const KindWithUnknown = Type.Union(ORIGIN_KINDS_WITH_UNKNOWN.map((kind) => Type.Literal(kind)));
const State = Type.Union([
  Type.Literal("in_line"),
  Type.Literal("for_review"),
  Type.Literal("exceeded"),
]);
const ThresholdWithUnknown = closed({
  origin: KindWithUnknown,
  thresholdPercent: Type.Number({ minimum: 0, maximum: 100 }),
  strictness: Strictness,
});
const OriginParamWithUnknown = closed({ origin: KindWithUnknown });

export const originThresholdsSecondGet = defineRoute({
  id: "institution.origin-thresholds-second.get",
  method: "GET",
  path: "/api/v1/institution/origin-thresholds-v2",
  inventory: "app/api/institution/origin-thresholds-v2/route.ts",
  access: "institution_admin",
  summary:
    "The thresholds of the caller's institution per kind of origin, second version, for an administrator of it: at most one per kind of the seven (typed, assistant_inserted, assistant_match, imported_file, pasted_known, pasted_unknown, unknown_input), in this order, an empty list while the faculty has written none (there are no defaults). institution.origin-thresholds.get never lists unknown_input. No query: any query parameter is 422. A teacher, a student and an account without a confirmed administrator role are 403.",
  description:
    "Since D-343 and D-345 (24 December 2026) no institution holds a threshold for unknown_input or typed: the list never names them, also when one was set before. The closed list of the answer keeps the seven kinds only so that existing clients stay valid. This supersedes the 'at most one per kind of the seven' of the summary.",
  request: { query: Type.Object({}, { maxProperties: 0 }) },
  responses: [
    {
      status: 200,
      description: "the thresholds written so far",
      body: closed({ thresholds: Type.Array(ThresholdWithUnknown, { maxItems: 7 }) }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const originThresholdSecondPut = defineRoute({
  id: "institution.origin-threshold-second.put",
  method: "PUT",
  path: "/api/v1/institution/origin-thresholds-v2/{origin}",
  inventory: "app/api/institution/origin-thresholds-v2/[origin]/route.ts",
  access: "institution_admin",
  summary:
    "An administrator of the institution sets the threshold of one kind of origin of the seven, unknown_input included: exactly {thresholdPercent, strictness}, at most 1 KiB, sent as application/json, as institution.origin-threshold.put does for the six. The threshold is a whole percent, 0 to 100, and strictness is hard or soft. changed is false when the kind already held exactly this and nothing is recorded. A kind outside the seven, a value outside these or a malformed body is 422. A teacher, a student and an account without a confirmed administrator role are 403. The change is recorded in the audit trail in the same transaction. Success follows the database commit.",
  description:
    "Since D-343 and D-345 (24 December 2026) unknown_input and typed hold no threshold: this request is 422 invalid_input for them, whatever the value and also when one was set before; nothing is written or recorded. A caller who may not write is still 403 first. The path keeps the seven kinds only so that existing clients get this answer. This supersedes the 'unknown_input included' of the summary.",
  request: {
    params: OriginParamWithUnknown,
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: closed({
      thresholdPercent: Type.Integer({ minimum: 0, maximum: 100 }),
      strictness: Strictness,
    }),
  },
  responses: [
    {
      status: 200,
      description: "the threshold is set",
      body: closed({ changed: Type.Boolean() }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(403, "forbidden"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const originThresholdSecondDelete = defineRoute({
  id: "institution.origin-threshold-second.delete",
  method: "DELETE",
  path: "/api/v1/institution/origin-thresholds-v2/{origin}",
  inventory: "app/api/institution/origin-thresholds-v2/[origin]/route.ts",
  access: "institution_admin",
  summary:
    "An administrator of the institution removes the threshold of one kind of origin of the seven, unknown_input included; the kind has none from then on and nothing is compared for it. 204 also when the kind had none (nothing is recorded then). No body. A kind outside the seven is 422. A teacher, a student and an account without a confirmed administrator role are 403. The removal is recorded in the audit trail in the same transaction.",
  description:
    "Since D-343 and D-345 (24 December 2026) a threshold of unknown_input or typed set before does nothing, but it can still be removed here: 204, with the removal in the audit trail, and 204 without a record when there is none.",
  request: { params: OriginParamWithUnknown },
  responses: [{ status: 204, description: "the kind has no threshold" }],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const workOriginThresholdsSecondGet = defineRoute({
  id: "work.origin-thresholds-second.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/origin-thresholds/v2",
  inventory: "app/api/works/[documentId]/origin-thresholds/v2/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "The comparison of a work with the thresholds of its faculty, second version: one entry per kind of the seven that HAS a threshold, in the order of the list, each in_line (the share is at or below the threshold), for_review (above a soft threshold) or exceeded (above a hard threshold), with measuredPercent (X), the share of the kind as work.origin-composition-second.get answers it, and thresholdPercent (Y), the threshold of the faculty; in_line is always X <= Y. An empty list while the faculty has no thresholds. It is a statement of conformity with the rules of the faculty, not an assessment of the student, and it blocks nothing. Nothing is summed across kinds. The same answer for the student who owns the work and for its readers. Another's, an unknown or a malformed work returns 404.",
  description:
    "Since D-343 and D-345 (24 December 2026) unknown_input and typed are never compared, also when the institution set a threshold for them before; their shares stay in work.origin-composition-second.get. The closed list of the answer keeps the seven kinds only so that existing clients stay valid." +
    RULES_TEXT,
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description: "the state per kind that has a threshold",
      body: closed({
        comparison: Type.Array(
          closed({
            origin: KindWithUnknown,
            state: State,
            /** X: the share of the kind in the work, 0 to 100, one decimal. */
            measuredPercent: Type.Number({ minimum: 0, maximum: 100 }),
            /** Y: the threshold of the faculty for the kind, 0 to 100. */
            thresholdPercent: Type.Number({ minimum: 0, maximum: 100 }),
          }),
          { maxItems: 7 },
        ),
        rules: Type.Optional(Rules),
      }),
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const originThresholdsRoutes = [
  originThresholdsGet,
  originThresholdPut,
  originThresholdDelete,
  workOriginThresholdsGet,
  originThresholdsSecondGet,
  originThresholdSecondPut,
  originThresholdSecondDelete,
  workOriginThresholdsSecondGet,
] as const;
