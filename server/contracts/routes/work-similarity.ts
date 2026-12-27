import { Type, type Static } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { WorkId } from "./collaboration.ts";
import {
  EXCLUSION_RECORD,
  EXCLUSION_REFUSALS,
  ExclusionReason,
  ExclusionText,
  ExclusionUuid,
  REPORT_EXCLUSION_MAX_BODY_BYTES,
  REPORT_EXCLUSIONS_MAX,
} from "./report-exclusions.ts";
import { MUTATION_GUARD } from "./shared.ts";
import { END } from "./teacher.ts";

// PODUDARNOST-SRV (D-260): the check of a work's text against public sources, made by the separate
// service of ductura/Ductura-plagijat-cisto. The server decides who may ask and sends the text; the
// service never reads a session. The owner may ask at any time; a teacher only about the submitted
// text, and is never told of a check the student made before submission. After submission both read
// the same report. A share of matching words says nothing of authorship, blocks nothing and enters
// no grade. Off by default: the first answer is then {state: "off"} and nothing leaves the server.

const Offset = Type.Integer({ minimum: 0, maximum: 4_194_304 });
/** UTF-16 offsets, end exclusive. */
const Range = closed({ start: Offset, end: Offset });
const Ranges = Type.Array(Range, { maxItems: 20_000 });
const Words = Type.Integer({ minimum: 0, maximum: 4_194_304 });
const Percent = Type.Number({ minimum: 0, maximum: 100 });
const Moment = Type.String({
  pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\\.[0-9]{3}Z(?![\\s\\S])",
});
const SourceId = Type.String({ pattern: "^[0-9a-f]{16}(?![\\s\\S])" });
const HttpUrl = Type.String({ pattern: "^https?://", maxLength: 4096 });
const Revision = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });

/** As categorizeSimilarity in server/domain/similarity-categories. */
export const SIMILARITY_MATCH_CATEGORIES = [
  "correctly-cited",
  "cited-without-quotes",
  "uncited",
  "own-earlier",
] as const;
export const SIMILARITY_UNREADABLE_REASONS = ["too_little_text", "not_readable"] as const;

const Match = closed({
  sourceId: SourceId,
  category: Type.Union(SIMILARITY_MATCH_CATEGORIES.map((value) => Type.Literal(value))),
  /** The passage in `text` of the report, and the words in it that are the same in the source. */
  start: Offset,
  end: Offset,
  same: Ranges,
  words: Words,
  /** The passage in the source; null when it is no longer available. */
  source: Type.Union([
    closed({
      before: Type.String({ maxLength: 2000 }),
      text: Type.String({ maxLength: 2_097_152 }),
      after: Type.String({ maxLength: 2000 }),
      same: Ranges,
      page: Type.Union([Type.Integer({ minimum: 1 }), Type.Null()]),
    }),
    Type.Null(),
  ]),
  /** The marked copy of work.similarity-source.get; fragment is the place of this match in it. */
  copy: Type.Union([
    closed({
      part: Type.Union([Type.Literal("page"), Type.Literal("pdf")]),
      fragment: Type.String({ pattern: "^(?:page=[0-9]{1,6}|ductura-n[0-9]{1,6})?(?![\\s\\S])" }),
    }),
    Type.Null(),
  ]),
});

const Source = closed({
  id: SourceId,
  title: Type.String({ maxLength: 2000 }),
  author: Type.Union([Type.String({ maxLength: 2000 }), Type.Null()]),
  year: Type.Union([Type.Integer({ minimum: 0, maximum: 9999 }), Type.Null()]),
  url: Type.Union([HttpUrl, Type.Null()]),
  /** The words of the work first found in this source; their sum is the numerator of the share. */
  words: Words,
  /** When the page was read on the internet; null for a source that was not read there. */
  readAt: Type.Union([Moment, Type.Null()]),
});

/** A work of the bibliography found in the list of works of Hrčak and Dabar, or in Crossref. */
const Reference = closed({
  /** The entry in `text` of the report. */
  start: Offset,
  end: Offset,
  title: Type.String({ minLength: 1, maxLength: 2000 }),
  author: Type.Union([Type.String({ maxLength: 2000 }), Type.Null()]),
  year: Type.Union([Type.Integer({ minimum: 0, maximum: 9999 }), Type.Null()]),
  url: HttpUrl,
  /** The year in the work differs from `year` by more than one. */
  otherYear: Type.Boolean(),
  /** A notice of the publisher in Crossref that the work is retracted, in part or whole, or in doubt. */
  retraction: Type.Union([
    closed({
      kind: Type.Union([
        Type.Literal("retracted"),
        Type.Literal("partial"),
        Type.Literal("concern"),
      ]),
      date: Type.Union([Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" }), Type.Null()]),
      url: Type.Union([HttpUrl, Type.Null()]),
    }),
    Type.Null(),
  ]),
});

export const SimilarityReport = closed({
  text: Type.String({ maxLength: 4_194_304 }),
  /** round(100 * matchedWords / countedWords, 1) */
  percent: Percent,
  matchedWords: Words,
  countedWords: Words,
  checkedAt: Moment,
  sources: Type.Array(Source, { maxItems: 5000 }),
  matches: Type.Array(Match, { maxItems: 20_000 }),
  /** Parts of the text that were not compared, always named. */
  notCompared: Type.Array(
    closed({
      kind: Type.Union(
        (["bibliography", "footnote", "template"] as const).map((value) => Type.Literal(value)),
      ),
      start: Offset,
      end: Offset,
    }),
    { maxItems: 20_000 },
  ),
  /** What was searched on the internet; null when nothing was. While running, this is a first result and may still change. */
  internet: Type.Union([
    closed({
      running: Type.Boolean(),
      passages: Words,
      notSearched: Words,
      pages: Words,
      wholeWeb: Type.Boolean(),
    }),
    Type.Null(),
  ]),
  /**
   * PODUDARNOST-LITERATURA: the bibliography against the list of works of Hrčak and Dabar; null when
   * it was not compared. The list has no books and few foreign works, so an entry that is not found
   * says nothing: only the number of entries is given, never which of them are missing.
   */
  references: Type.Union([
    closed({
      entries: Words,
      found: Type.Array(Reference, { maxItems: 5000 }),
      /**
       * Foreign works are looked up in Crossref only when the internet is searched: "off" when they
       * are not, "running" while they are, "partial" when Crossref did not answer for every entry.
       */
      foreign: Type.Union([
        Type.Literal("off"),
        Type.Literal("running"),
        Type.Literal("done"),
        Type.Literal("partial"),
      ]),
    }),
    Type.Null(),
  ]),
});

/**
 * PODUDARNOST-IZUZIMANJE-SRV: a source a teacher left out of the share, with a reason. Its title and
 * address are those of the moment it was excluded, so the record stands alone. The report is never
 * changed and no exclusion is ever removed; the student reads the same record as the teachers.
 */
export const SimilarityExclusion = closed({
  exclusionId: ExclusionUuid,
  source: closed({
    id: SourceId,
    title: Type.String({ minLength: 1, maxLength: 2000 }),
    url: Type.Union([HttpUrl, Type.Null()]),
  }),
  ...EXCLUSION_RECORD,
});

/**
 * PODUDARNOST-POSTAVKE-SRV: how the teacher of a course asks the share of one assignment to be
 * counted. The report and `share` stay as they are; the page counts with these settings and always
 * says so. minSource is in percent of the work; `without` is a kind of source that is left out.
 */
const COUNTING = {
  categories: Type.Array(
    Type.Union(SIMILARITY_MATCH_CATEGORIES.map((value) => Type.Literal(value))),
    { minItems: 1, maxItems: 4, uniqueItems: true },
  ),
  minWords: Type.Union(([8, 10, 15, 20, 30] as const).map((value) => Type.Literal(value))),
  minSource: Type.Union(([0, 0.5, 1, 2, 5] as const).map((value) => Type.Literal(value))),
  without: Type.Union([Type.Literal("paper"), Type.Literal("web"), Type.Null()]),
};
/**
 * own is false to return the assignment to the settings of the application; the other fields are
 * then only checked. A kind named twice is 422 from the server (no uniqueItems in a request schema).
 */
export const SimilaritySettingsInput = closed({
  own: Type.Boolean(),
  ...COUNTING,
  categories: Type.Array(COUNTING.categories.items, { minItems: 1, maxItems: 4 }),
});
export type SimilaritySettingsInput = Static<typeof SimilaritySettingsInput>;
export const SimilaritySettings = closed({ ...COUNTING, setAt: Moment });
export type SimilaritySettings = Static<typeof SimilaritySettings>;
const SettingsOrNone = Type.Union([SimilaritySettings, Type.Null()]);

const version = {
  revision: Revision,
  submitted: Type.Boolean(),
  /** Of the assignment; null when its teacher set none. The student reads them before the first check. */
  settings: SettingsOrNone,
};

/** Exactly one of these; the state names which. */
export const SimilarityState = Type.Union([
  closed({ state: Type.Literal("off") }),
  closed({ state: Type.Literal("not_submitted") }),
  closed({ state: Type.Literal("none"), ...version }),
  closed({ state: Type.Literal("running"), ...version }),
  closed({ state: Type.Literal("failed"), ...version }),
  closed({ state: Type.Literal("outdated"), ...version }),
  closed({
    state: Type.Literal("unreadable"),
    ...version,
    reason: Type.Union(SIMILARITY_UNREADABLE_REASONS.map((value) => Type.Literal(value))),
  }),
  closed({
    state: Type.Literal("done"),
    ...version,
    report: SimilarityReport,
    /** Every exclusion of a source of this work with its restoration, in the order made. */
    exclusions: Type.Array(SimilarityExclusion, { maxItems: REPORT_EXCLUSIONS_MAX }),
    /**
     * The share without the sources that are excluded now; the same as in the report when there is
     * none. A word that another source has too stays in it.
     */
    share: closed({ percent: Percent, matchedWords: Words }),
  }),
]);

const params = closed({ documentId: WorkId });

export const workSimilarityGet = defineRoute({
  id: "work.similarity.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/similarity",
  inventory: "app/api/works/[documentId]/similarity/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "The check of the newest version of a work against public sources: {state}, off while the check is turned off here, none before one was asked for, running, failed, outdated when the text changed since, unreadable with a closed reason, or done with the report (the text compared, the share of matching words, the sources, every match with its place in the work and in the source, what was not compared and what was searched on the internet; while internet.running it is a first result that may still change), the sources a teacher excluded with their reasons and restorations, and the share without them; the report itself never changes. Reading starts nothing. The owner and a teacher of the work read the same report of the submitted text; a teacher of a work that is not submitted reads not_submitted and nothing of a check the student made before. A teacher's read writes the access log. Another's, an unknown or a malformed work returns 404.",
  request: { params },
  responses: [{ status: 200, description: "the state of the check", body: SimilarityState }],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const workSimilarityPost = defineRoute({
  id: "work.similarity.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/similarity",
  inventory: "app/api/works/[documentId]/similarity/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "Asks for the check of the newest version of a work; no body. Answers 202 when it runs or is already there; work.similarity.get then says how it goes. A submitted text is checked once; a text before submission at most once in five minutes, sooner is 429 with Retry-After. A teacher may ask only about a submitted work. A work that is not submitted (for a teacher), another's, an unknown or a malformed work returns 404. 503 while the check is turned off.",
  request: { params },
  responses: [{ status: 202, description: "the check is running or done" }],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(429, "too_many_attempts"),
    error(503, "unavailable"),
  ],
});

export const workSimilaritySourceGet = defineRoute({
  id: "work.similarity-source.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/similarity/sources/{sourceId}",
  inventory: "app/api/works/[documentId]/similarity/sources/[sourceId]/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "The copy of one source of the report as it was read, with the matching words marked red: the web page (part=page, the default) or its PDF (part=pdf). A page is somebody else's: it is served sandboxed, with no script, form, frame or access to this origin. For the readers of work.similarity.get and only for a report that is done. A source without a copy, one not in the report, another's, an unknown or a malformed work returns 404.",
  request: {
    params: closed({ documentId: WorkId, sourceId: SourceId }),
    query: closed({
      part: Type.Optional(Type.Union([Type.Literal("page"), Type.Literal("pdf")])),
    }),
  },
  responses: [
    {
      status: 200,
      description: "the marked copy",
      contentType: ["text/html", "application/pdf"],
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const workSimilarityExclusionsPost = defineRoute({
  id: "work.similarity-exclusions.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/similarity/exclusions",
  inventory: "app/api/works/[documentId]/similarity/exclusions/route.ts",
  access: "course_teacher",
  summary:
    "A reader of a submitted work (the teacher of the course or of the seminar group, the mentor) leaves one source of its finished check out of the share, exactly {sourceId, reason, text}: sourceId a source of the report, reason one of assignment_template, own_earlier_work, quotation and other, text the reason, 1 to 2000 characters (NFC, not blank, no control character but newline and tab), required. Answers 201 with the exclusion as work.similarity.get lists it. The report itself is not changed, and the student reads the same record. A source that is already excluded and not restored is 409. A body that is not exactly this, or a work that already has 1000 exclusions, is 422. The student who owns the work, anyone without the relation, a work that is not submitted, a check that is not done, a source that is not in the report and an unknown or malformed work get 404. 503 while the check is turned off.",
  request: {
    params,
    contentType: "application/json",
    maxBodyBytes: REPORT_EXCLUSION_MAX_BODY_BYTES,
    body: closed({ sourceId: SourceId, reason: ExclusionReason, text: ExclusionText }),
  },
  responses: [{ status: 201, description: "the source is excluded", body: SimilarityExclusion }],
  errors: EXCLUSION_REFUSALS,
});

export const workSimilarityExclusionRestorePost = defineRoute({
  id: "work.similarity-exclusion-restore.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/similarity/exclusions/{exclusionId}/restore",
  inventory: "app/api/works/[documentId]/similarity/exclusions/[exclusionId]/restore/route.ts",
  access: "course_teacher",
  summary:
    "A reader of a submitted work takes back an exclusion of a source, exactly {text}: the reason, 1 to 2000 characters, as for an exclusion, required. The exclusion stays in the record with its restoration; the source counts again and may be excluded again later as a new exclusion. Answers 200 with the exclusion and its restoration. An exclusion already restored is 409. A body that is not exactly this or an exclusion id that is not a UUID is 422. The student who owns the work, anyone without the relation, a work that is not submitted, an exclusion of another work, an unknown exclusion and an unknown or malformed work get 404. 503 while the check is turned off.",
  request: {
    params: closed({
      documentId: WorkId,
      exclusionId: Type.String({ minLength: 1, maxLength: 64 }),
    }),
    contentType: "application/json",
    maxBodyBytes: REPORT_EXCLUSION_MAX_BODY_BYTES,
    body: closed({ text: ExclusionText }),
  },
  responses: [{ status: 200, description: "the source counts again", body: SimilarityExclusion }],
  errors: EXCLUSION_REFUSALS,
});

/** enabled is false while the check is turned off here; settings is null when none are set. */
export const AssignmentSimilarity = closed({ enabled: Type.Boolean(), settings: SettingsOrNone });
const assignmentParams = closed({
  assignmentId: Type.String({
    pattern: `^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}${END}`,
  }),
});
const ASSIGNMENT_PATH = "/api/v1/teacher/assignments/{assignmentId}/similarity-settings";
const ASSIGNMENT_INVENTORY =
  "app/api/teacher/assignments/[assignmentId]/similarity-settings/route.ts";
const WHO =
  "Only the teacher of the course of a course assignment: a student, a teacher of another course or institution, a mentorship assignment, an unknown and a malformed id all read the same 404.";

export const teacherAssignmentSimilarityGet = defineRoute({
  id: "teacher.assignment-similarity.get",
  method: "GET",
  path: ASSIGNMENT_PATH,
  inventory: ASSIGNMENT_INVENTORY,
  access: "course_teacher",
  summary: `How the share of the similarity check is counted for one course assignment: {enabled, settings}; enabled is false while the check is turned off here, settings null while none are set. ${WHO}`,
  request: { params: assignmentParams },
  responses: [
    {
      status: 200,
      description: "the settings of the assignment",
      body: AssignmentSimilarity,
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const teacherAssignmentSimilarityPut = defineRoute({
  id: "teacher.assignment-similarity.put",
  method: "PUT",
  path: ASSIGNMENT_PATH,
  inventory: ASSIGNMENT_INVENTORY,
  access: "course_teacher",
  summary: `Sets how the share of the similarity check is counted for one course assignment, exactly {own, categories, minWords, minSource, without}; own false returns it to the settings of the application. At least one kind of match, none twice. The students of the assignment read them at once in work.similarity.get, with the time they were set; no report changes. 503 while the check is turned off here. ${WHO}`,
  request: {
    params: assignmentParams,
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: SimilaritySettingsInput,
  },
  responses: [
    {
      status: 200,
      description: "the settings now",
      body: AssignmentSimilarity,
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

export const workSimilarityRoutes = [
  teacherAssignmentSimilarityGet,
  teacherAssignmentSimilarityPut,
  workSimilarityGet,
  workSimilarityPost,
  workSimilaritySourceGet,
  workSimilarityExclusionsPost,
  workSimilarityExclusionRestorePost,
] as const;
