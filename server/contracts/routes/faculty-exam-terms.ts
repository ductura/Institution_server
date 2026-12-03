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
// student-work.works.get (facultyExamTerm).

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

export const facultyExamTermsRoutes = [
  facultyExamTermsGet,
  facultyExamTermsPost,
  facultyExamTermsDelete,
] as const;
