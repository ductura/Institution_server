import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

// SRV-ED-ROK-FAKULTETA (Ductus#2063; owner decision of 3. 12.): the faculty's
// due date is an exam term the faculty publishes on its own web pages. A
// confirmed administrator of the institution enters the terms by hand: a day,
// a name and the link to the faculty's page the term comes from. The server
// never opens that link. A term never changes; a wrong one is withdrawn. The
// institution and the author come only from the session; an account that is
// not a confirmed administrator is 403. The student reads the nearest term on
// student-work.works.get (facultyExamTerm), start-only; v2 is below.

/** The longest name of a term, in characters (institution.is_exam_term_name). */
export const EXAM_TERM_NAME_MAX = 120;
/** The longest source link (institution.is_exam_term_source). */
export const EXAM_TERM_SOURCE_MAX = 2048;
/** The most standing terms of one institution. */
export const EXAM_TERMS_MAX = 500;

const Uuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });
/** A calendar day from 2000-01-01 to 2099-12-31; a day that does not exist is 422. */
export const ExamTermDay = Type.String({
  pattern: "^20\\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])$",
});
/** The name as the faculty calls the term, e.g. "Zimski ispitni rok". */
export const ExamTermName = Type.String({ minLength: 1, maxLength: EXAM_TERM_NAME_MAX });
/**
 * The faculty's page the term is taken from: https, printable ASCII only (an
 * international domain in punycode), no user or password, at most 2048.
 */
export const ExamTermSource = Type.String({
  minLength: 9,
  maxLength: EXAM_TERM_SOURCE_MAX,
  pattern: "^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?([/?#][!-~]*)?$",
});

/** One standing term as the administrator lists it. */
export const FacultyExamTerm = closed({
  termId: Uuid,
  name: ExamTermName,
  startsOn: ExamTermDay,
  sourceUrl: ExamTermSource,
  addedAt: Instant,
});

/** The nearest term a student is shown, with its source. */
export const NearestFacultyExamTerm = closed({
  name: ExamTermName,
  startsOn: ExamTermDay,
  sourceUrl: ExamTermSource,
});

const NOT_ADMIN =
  "A teacher, a student and an account without a confirmed administrator role are 403.";

export const facultyExamTermsGet = defineRoute({
  id: "institution.faculty-exam-terms.get",
  method: "GET",
  path: "/api/v1/institution/faculty-exam-terms",
  inventory: "app/api/institution/faculty-exam-terms/route.ts",
  access: "institution_admin",
  summary: `The standing exam terms of the caller's institution for an administrator of it, by day, then name, then id (an empty list when none is entered). Withdrawn terms are not listed. No query: any query parameter is 422. ${NOT_ADMIN}`,
  request: { query: Type.Object({}, { maxProperties: 0 }) },
  responses: [
    {
      status: 200,
      description: "the standing terms",
      body: closed({ terms: Type.Array(FacultyExamTerm, { maxItems: EXAM_TERMS_MAX }) }),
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

export const facultyExamTermsPost = defineRoute({
  id: "institution.faculty-exam-terms.post",
  method: "POST",
  path: "/api/v1/institution/faculty-exam-terms",
  inventory: "app/api/institution/faculty-exam-terms/route.ts",
  access: "institution_admin",
  summary: `An administrator of the institution enters an exam term the faculty publishes on its pages: exactly {name, startsOn, sourceUrl}, at most 4 KiB, sent as application/json. name is 1 to 120 characters, NFC, with no control or bidi character and no space at either end; startsOn is a day that exists, from 2000-01-01 to 2099-12-31; sourceUrl is the https link of the faculty's page, printable ASCII, without user or password, at most 2048 characters. Anything else is 422 invalid_input. The same day, name and source as a standing term answers that term and writes nothing (a retry); the same day and name with another source, or a 501st standing term, is 409 conflict. The server never opens the link. ${NOT_ADMIN} The institution, the author and the time come from the session and the database clock. Success follows the database commit.`,
  request: {
    contentType: "application/json",
    maxBodyBytes: 4096,
    body: closed({ name: ExamTermName, startsOn: ExamTermDay, sourceUrl: ExamTermSource }),
  },
  responses: [
    {
      status: 201,
      description: "the term is entered, or was already",
      body: closed({ termId: Uuid }),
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

export const facultyExamTermsDelete = defineRoute({
  id: "institution.faculty-exam-terms.delete",
  method: "DELETE",
  path: "/api/v1/institution/faculty-exam-terms/{termId}",
  inventory: "app/api/institution/faculty-exam-terms/[termId]/route.ts",
  access: "institution_admin",
  summary: `An administrator of the institution withdraws a standing exam term of it; no body. The term is kept with who withdrew it and when, and is no longer listed or shown to a student. An unknown term, another institution's, one already withdrawn and a malformed id are the same 404. ${NOT_ADMIN}`,
  request: { params: closed({ termId: Type.String({ minLength: 1 }) }) },
  responses: [{ status: 204, description: "the term is withdrawn" }],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

// SRV-ROK-V2 (Ductus#2063 c.7396688421, owner decision of 4. 12.): exam terms
// v2, separate routes beside the v1 ones (whose bodies and answers stay as they
// are; the v1 shapes are closed). A v2 term is a period of calendar days in
// Zagreb, both ends included, of a kind, or a written window inside a period.
// v1 and v2 are two views of the same rows: the v2 list shows a v1 term with a
// null end and kind; v1 shows a v2 term start-only. A term is withdrawn through
// the v1 DELETE, a period together with its written windows.

/** The longest public note on a term, in characters (institution.is_exam_term_note). */
export const EXAM_TERM_NOTE_MAX = 500;

/** regular: an exam term; preterm: before the regular one; extraordinary: outside the calendar. */
export const ExamTermKind = Type.Union([
  Type.Literal("regular"),
  Type.Literal("preterm"),
  Type.Literal("extraordinary"),
]);
/** period: a whole term; written_window: the written part of a period, under it. */
export const ExamTermGranularity = Type.Union([
  Type.Literal("period"),
  Type.Literal("written_window"),
]);
/** A public note (semester, study); information, never a right to an exam. */
export const ExamTermNote = Type.String({ minLength: 1, maxLength: EXAM_TERM_NOTE_MAX });
/** current: startsOn <= today <= endsOn in Zagreb; upcoming: today < startsOn. */
export const ExamTermState = Type.Union([Type.Literal("current"), Type.Literal("upcoming")]);

/** One standing term as the administrator lists it in v2; a v1 term has a null end and kind. */
export const FacultyExamTermV2 = closed({
  termId: Uuid,
  parentTermId: Type.Union([Uuid, Type.Null()]),
  name: ExamTermName,
  startsOn: ExamTermDay,
  endsOn: Type.Union([ExamTermDay, Type.Null()]),
  kind: Type.Union([ExamTermKind, Type.Null()]),
  granularity: ExamTermGranularity,
  sourceUrl: ExamTermSource,
  scopeNote: Type.Union([ExamTermNote, Type.Null()]),
  addedAt: Instant,
});

/** A written window of a period as the student sees it. */
export const StudentExamTermWindow = closed({
  name: ExamTermName,
  startsOn: ExamTermDay,
  endsOn: ExamTermDay,
  state: ExamTermState,
  sourceUrl: ExamTermSource,
  scopeNote: Type.Union([ExamTermNote, Type.Null()]),
});

/**
 * A period as the student sees it, with its current and upcoming written
 * windows. A v1 term has a null end and kind: its end is not recorded.
 */
export const StudentExamTermPeriod = closed({
  name: ExamTermName,
  startsOn: ExamTermDay,
  endsOn: Type.Union([ExamTermDay, Type.Null()]),
  kind: Type.Union([ExamTermKind, Type.Null()]),
  state: ExamTermState,
  sourceUrl: ExamTermSource,
  scopeNote: Type.Union([ExamTermNote, Type.Null()]),
  writtenWindows: Type.Array(StudentExamTermWindow, { maxItems: EXAM_TERMS_MAX }),
});

export const facultyExamTermsV2Get = defineRoute({
  id: "institution.faculty-exam-terms.second.get",
  method: "GET",
  path: "/api/v1/institution/faculty-exam-terms-v2",
  inventory: "app/api/institution/faculty-exam-terms-v2/route.ts",
  access: "institution_admin",
  summary: `The standing exam terms of the caller's institution for an administrator of it, in v2: every term with its end, kind, granularity, parent and note, by day, then name, then id (an empty list when none is entered). A term entered through v1 has a null endsOn and kind (its end is not recorded) and the granularity period. A written window names its period in parentTermId. Withdrawn terms are not listed. No query: any query parameter is 422. ${NOT_ADMIN}`,
  request: { query: Type.Object({}, { maxProperties: 0 }) },
  responses: [
    {
      status: 200,
      description: "the standing terms",
      body: closed({ terms: Type.Array(FacultyExamTermV2, { maxItems: EXAM_TERMS_MAX }) }),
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

export const facultyExamTermsV2Post = defineRoute({
  id: "institution.faculty-exam-terms.second.post",
  method: "POST",
  path: "/api/v1/institution/faculty-exam-terms-v2",
  inventory: "app/api/institution/faculty-exam-terms-v2/route.ts",
  access: "institution_admin",
  summary: `An administrator of the institution enters an exam term in v2: {name, startsOn, endsOn, kind, sourceUrl} and optionally granularity (period when absent), parentTermId and scopeNote, nothing else, at most 4 KiB, sent as application/json. Days are calendar days in Zagreb, both ends included: startsOn and endsOn are days that exist, from 2000-01-01 to 2099-12-31, endsOn not before startsOn (a one-day term has both equal). kind is regular, preterm or extraordinary. A written_window is exactly a term with a parentTermId: a standing period of the same institution, itself no written window and not a v1 term, whose days include the window's; a period has no parentTermId. scopeNote is a public note of 1 to 500 characters, NFC, the characters of a name; it is information, never a right to an exam. name and sourceUrl as in v1. Anything else, a reversed interval and a window outside its period are 422 invalid_input; a parentTermId that is unknown, another institution's or withdrawn is the same 404 not_found (one that is no UUID fails the closed schema: 422). The same day and name as a standing term with all the rest the same answers that term and writes nothing (a retry); with anything else different (end, kind, granularity, parent, note, source, or a v1 term), or a 501st standing term, it is 409 conflict: a term is corrected by withdrawing it and entering it again. The server never opens the link. ${NOT_ADMIN} The institution, the author and the time come from the session and the database clock. Success follows the database commit.`,
  request: {
    contentType: "application/json",
    maxBodyBytes: 4096,
    body: closed({
      name: ExamTermName,
      startsOn: ExamTermDay,
      endsOn: ExamTermDay,
      kind: ExamTermKind,
      granularity: Type.Optional(ExamTermGranularity),
      parentTermId: Type.Optional(Uuid),
      scopeNote: Type.Optional(ExamTermNote),
      sourceUrl: ExamTermSource,
    }),
  },
  responses: [
    {
      status: 201,
      description: "the term is entered, or was already",
      body: closed({ termId: Uuid }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(422, "invalid_input"),
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

export const facultyExamTermsV2StudentGet = defineRoute({
  id: "institution.faculty-exam-terms.second.student.get",
  method: "GET",
  path: "/api/v1/institution/faculty-exam-terms-v2/student",
  inventory: "app/api/institution/faculty-exam-terms-v2/student/route.ts",
  access: "student",
  summary:
    "The faculty's exam terms for a student of the caller's institution (an open student membership of one of its courses, or the student of an open mentorship with an assignment), on today's calendar day in Zagreb, read only. primary is the first period: a current one (startsOn <= today <= endsOn) before an upcoming one, then by startsOn, endsOn and id; null when no period is current or upcoming. alsoCurrent lists every other current period in the same order, so overlapping periods are never hidden. Each period carries its current and upcoming written windows, by startsOn; a window never competes with its period. Ended and withdrawn terms are never shown. A term entered through v1 has a null endsOn and kind: it is current only on its first day and upcoming before it, never after, and no end is invented. These are the faculty's public exam periods, not the date of any exam of the student, the due date of a work, nor a right to sit an exam. The institution comes only from the session. No query: any query parameter is 422. An account that is no student of an institution (a teacher, an administrator, a student whose memberships are all closed) is 404, as for a route that does not exist.",
  request: { query: Type.Object({}, { maxProperties: 0 }) },
  responses: [
    {
      status: 200,
      description: "the first period and the other current ones",
      body: closed({
        primary: Type.Union([StudentExamTermPeriod, Type.Null()]),
        alsoCurrent: Type.Array(StudentExamTermPeriod, { maxItems: EXAM_TERMS_MAX }),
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

export const facultyExamTermsRoutes = [
  facultyExamTermsGet,
  facultyExamTermsPost,
  facultyExamTermsDelete,
  facultyExamTermsV2Get,
  facultyExamTermsV2Post,
  facultyExamTermsV2StudentGet,
] as const;
