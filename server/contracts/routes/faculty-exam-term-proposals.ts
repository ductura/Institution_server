import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import {
  ExamTermDay,
  ExamTermGranularity,
  ExamTermKind,
  ExamTermName,
  ExamTermNote,
  ExamTermSource,
} from "./faculty-exam-terms.ts";
import { MUTATION_GUARD } from "./shared.ts";

// SRV-ROK-PRIJEDLOZI (Ductus#2063; owner decision of 4. 12.): exam terms are
// collected automatically and a person confirms them with one click. A tool
// outside the server reads the faculty's public calendar and writes a
// ductura-local-calendar-proposal/1 document (Ductus#2063 c.7396684518). A
// confirmed administrator of the institution loads the terms of the own
// faculty from it as proposals, with the SHA-256 of each fetched source, the
// time of the fetch and the tool's label. The server never fetches anything.
// A proposal is never a term: confirming it enters it through the v2 logic
// (institution.faculty-exam-terms.second.post), never rewriting a standing term.
// docs/contracts/faculty-exam-term-proposals.md.

/** The most terms one load may propose. */
export const EXAM_TERM_PROPOSALS_LOAD_MAX = 200;
/** The most pending proposals of one institution. */
export const EXAM_TERM_PROPOSALS_MAX = 1000;
/** The most sources one load may name. */
export const EXAM_TERM_PROPOSAL_SOURCES_MAX = 20;

const Uuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });
/** A local key of the document ("erf", "fpz"); never an id of an institution. */
const LocalKey = Type.String({ pattern: "^[a-z0-9][a-z0-9-]{0,63}$" });
/** The label of the tool that wrote the proposal, e.g. "alat-rok-skupljac/1". */
export const ExamTermTool = Type.String({ pattern: "^[A-Za-z0-9][A-Za-z0-9._/@+-]{0,63}$" });
/** The SHA-256 of the fetched source, 64 lower-case hex digits. */
export const SourceSha256 = Type.String({ pattern: "^[0-9a-f]{64}$" });
const Text = (max: number) => Type.String({ minLength: 1, maxLength: max });

/** One faculty of the document. */
const CalendarFaculty = closed({
  key: LocalKey,
  name: Text(200),
  sourceUrl: ExamTermSource,
  academicCalendarUrl: Type.Optional(ExamTermSource),
  calendarAnnouncementUrl: Type.Optional(ExamTermSource),
});

/** One term of the document; parentId names the period of a written window by its local id. */
const CalendarTerm = closed({
  faculty: LocalKey,
  id: LocalKey,
  name: ExamTermName,
  startsOn: ExamTermDay,
  endsOn: ExamTermDay,
  kind: ExamTermKind,
  granularity: ExamTermGranularity,
  parentId: Type.Optional(LocalKey),
  sourceUrl: ExamTermSource,
  scopeNote: Type.Optional(ExamTermNote),
  localTimeNote: Type.Optional(Text(200)),
  additionalSourceUrl: Type.Optional(ExamTermSource),
});

/**
 * The fields of the document ductura-local-calendar-proposal/1, as the tool
 * writes it. The load body is the document with three more keys (facultyKey,
 * tool, sources) beside them, not a wrapper: the generated validators read one
 * level of nesting only.
 */
const CALENDAR_FIELDS = {
  schema: Type.Literal("ductura-local-calendar-proposal/1"),
  academicYear: Type.Optional(Type.String({ pattern: "^20\\d{2}/20\\d{2}$" })),
  verifiedOn: Type.Optional(ExamTermDay),
  timezone: Type.Literal("Europe/Zagreb"),
  dateSemantics: Type.Optional(Text(500)),
  demoOnly: Type.Optional(Type.Boolean()),
  notApiPayload: Type.Optional(Type.Boolean()),
  faculties: Type.Array(CalendarFaculty, { minItems: 1, maxItems: 20 }),
  terms: Type.Array(CalendarTerm, { minItems: 1, maxItems: EXAM_TERM_PROPOSALS_LOAD_MAX }),
  registrationNotes: Type.Optional(
    Type.Array(closed({ faculty: LocalKey, sourceUrl: ExamTermSource, note: Text(1000) }), {
      maxItems: 50,
    }),
  ),
  limitations: Type.Optional(Type.Array(Text(1000), { maxItems: 50 })),
};

/** What the tool fetched: a source link, the SHA-256 of its bytes and when. */
export const FetchedSource = closed({
  url: ExamTermSource,
  sha256: SourceSha256,
  fetchedAt: Instant,
});

/** One pending proposal as the administrator lists it. */
export const FacultyExamTermProposal = closed({
  proposalId: Uuid,
  name: ExamTermName,
  startsOn: ExamTermDay,
  endsOn: ExamTermDay,
  kind: ExamTermKind,
  granularity: ExamTermGranularity,
  /** The period of a written window, by its day and name; null for a period. */
  parent: Type.Union([closed({ name: ExamTermName, startsOn: ExamTermDay }), Type.Null()]),
  scopeNote: Type.Union([ExamTermNote, Type.Null()]),
  sourceUrl: ExamTermSource,
  sourceSha256: SourceSha256,
  fetchedAt: Instant,
  tool: ExamTermTool,
  loadedAt: Instant,
});

const NOT_ADMIN =
  "A teacher, a student and an account without a confirmed administrator role are 403.";
const NOT_FOUND =
  "An unknown proposal, another institution's and a malformed id are the same 404, checked after the role (403 first).";

export const facultyExamTermProposalsGet = defineRoute({
  id: "institution.faculty-exam-term-proposals.get",
  method: "GET",
  path: "/api/v1/institution/faculty-exam-term-proposals",
  inventory: "app/api/institution/faculty-exam-term-proposals/route.ts",
  access: "institution_admin",
  summary: `The pending exam term proposals of the caller's institution for an administrator of it, by day, a period before its written windows, then name, then id (an empty list when none is pending). Each carries the v2 fields of the term, the period of a written window by its day and name, the source with the SHA-256 the tool reported, when the tool fetched it, the tool's label and when the proposal was loaded. Confirmed, rejected and superseded proposals are not listed. No query: any query parameter is 422. ${NOT_ADMIN}`,
  request: { query: Type.Object({}, { maxProperties: 0 }) },
  responses: [
    {
      status: 200,
      description: "the pending proposals",
      body: closed({
        proposals: Type.Array(FacultyExamTermProposal, { maxItems: EXAM_TERM_PROPOSALS_MAX }),
      }),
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

export const facultyExamTermProposalsPost = defineRoute({
  id: "institution.faculty-exam-term-proposals.post",
  method: "POST",
  path: "/api/v1/institution/faculty-exam-term-proposals",
  inventory: "app/api/institution/faculty-exam-term-proposals/route.ts",
  access: "institution_admin",
  summary: `An administrator of the institution loads exam term proposals from a ductura-local-calendar-proposal/1 document: the document as the tool wrote it (schema, timezone Europe/Zagreb, faculties, terms and the optional academicYear, verifiedOn, dateSemantics, demoOnly, notApiPayload, registrationNotes, limitations) with exactly three more keys facultyKey, tool and sources, nothing else, at most 64 KiB, sent as application/json. facultyKey is the document's local key of the caller's own faculty (never an institution id), which must be among its faculties; only that faculty's terms are loaded, 1 to 200. sources lists what the tool fetched: each term's sourceUrl must be one of them, with the SHA-256 of the fetched bytes and fetchedAt (not in the future). tool is the tool's label. A written window names its period in parentId: a period of the same faculty in the document whose days include the window's. Term ids are unique in the document; two terms of the same day and name are refused. Days are calendar days in Zagreb, both ends included, days that exist. Anything else is 422 invalid_input and loads nothing: a load is all or nothing. A term whose latest proposal (pending, confirmed or rejected) has the same content (the v2 fields, the source and its SHA-256) is unchanged and loads nothing, so loading the same document again is a retry, and a confirmed or rejected term is not proposed again until its source changes; a changed term supersedes the pending proposal of its day and name. More than 1000 pending proposals is 409 conflict. The server never fetches anything and never opens a link. ${NOT_ADMIN} The institution, the author and the time come from the session and the database clock. Success follows the database commit.`,
  request: {
    contentType: "application/json",
    maxBodyBytes: 65_536,
    body: closed({
      ...CALENDAR_FIELDS,
      facultyKey: LocalKey,
      tool: ExamTermTool,
      sources: Type.Array(FetchedSource, {
        minItems: 1,
        maxItems: EXAM_TERM_PROPOSAL_SOURCES_MAX,
      }),
    }),
  },
  responses: [
    {
      status: 200,
      description: "the counts of the load",
      body: closed({
        added: Type.Integer({ minimum: 0, maximum: EXAM_TERM_PROPOSALS_LOAD_MAX }),
        unchanged: Type.Integer({ minimum: 0, maximum: EXAM_TERM_PROPOSALS_LOAD_MAX }),
        superseded: Type.Integer({ minimum: 0, maximum: EXAM_TERM_PROPOSALS_LOAD_MAX }),
      }),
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
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

export const facultyExamTermProposalConfirmPost = defineRoute({
  id: "institution.faculty-exam-term-proposals.confirm.post",
  method: "POST",
  path: "/api/v1/institution/faculty-exam-term-proposals/{proposalId}/confirm",
  inventory: "app/api/institution/faculty-exam-term-proposals/[proposalId]/confirm/route.ts",
  access: "institution_admin",
  summary: `An administrator of the institution confirms a pending proposal with one click; no body. The term is entered as a normal v2 term (the checks, role, limit and trail of institution.faculty-exam-terms.second.post) and its termId answered. A standing term of the same day and name with the same end, kind, granularity and period is the same term: its termId is answered and nothing is written to it (its source and note stay as they are). Any other standing term of that day and name (another end or kind, a window under another period, or a v1 term) is 409 conflict: a proposal never rewrites a confirmed term. A written window is confirmed only under a standing v2 period of its period's day and name whose days include the window's, else 409 (confirm the period first; a period standing with an earlier end keeps a window past it a conflict). A confirmed proposal answers its termId again (a retry); a rejected or superseded one is 409. ${NOT_FOUND} ${NOT_ADMIN}`,
  request: { params: closed({ proposalId: Type.String({ minLength: 1 }) }), maxBodyBytes: 0 },
  responses: [
    {
      status: 200,
      description: "the proposal is confirmed as this term",
      body: closed({ termId: Uuid }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

export const facultyExamTermProposalRejectPost = defineRoute({
  id: "institution.faculty-exam-term-proposals.reject.post",
  method: "POST",
  path: "/api/v1/institution/faculty-exam-term-proposals/{proposalId}/reject",
  inventory: "app/api/institution/faculty-exam-term-proposals/[proposalId]/reject/route.ts",
  access: "institution_admin",
  summary: `An administrator of the institution rejects a pending proposal; no body. It is kept with who rejected it and when, is no longer listed, and is not proposed again until its source changes. A rejected proposal again is a retry; a confirmed or superseded one is 409 conflict. ${NOT_FOUND} ${NOT_ADMIN}`,
  request: { params: closed({ proposalId: Type.String({ minLength: 1 }) }), maxBodyBytes: 0 },
  responses: [{ status: 204, description: "the proposal is rejected" }],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

export const facultyExamTermProposalsRoutes = [
  facultyExamTermProposalsGet,
  facultyExamTermProposalsPost,
  facultyExamTermProposalConfirmPost,
  facultyExamTermProposalRejectPost,
] as const;
