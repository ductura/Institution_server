import { Type, type Static } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import {
  CITATION_STYLES,
  PrintVersion,
  SubmissionApiVersion,
  SubmissionComponentsSha256,
} from "./text-check-config.ts";

// SRV-V17-FORMAT-RULES (val 17, provjera oblika): the format rules a student's work is checked
// against before submission, for one assignment. They are read, never stored: the word range is
// the current version of the assignment (student.assignment-requirements.get), the required
// sections and the citation style are the skeleton frozen on the assignment
// (student.assignment-template.get, SRV-V17-TEMPLATE-ASSIGN). The check itself is advisory and
// runs in the client; it never blocks a submission.
//
// IDE-F3-SRV-PREDAJA-BLOK (Daniel 18. 12. 2026, Ductus#2074 c.7837637082): the
// third major of the submission (submission.submit-third.post) reads the word
// range too, only to warn in its 200; it never refuses on it.
//
// Fields no source gives yet are explicit: minSources is 0 (the assignment has no such field,
// so no minimum), and font, size and spacing are null until the Lekta package is available
// (Q-11). No new table and no migration.
//
// SRV-LEKTA-VEZA (additive): when the work follows a Lekta profile (FAK-3-SRV:
// the student's choice, the institution's setting or the faculty that runs the
// course, app.my_work_rules) and the catalogue has a package for it
// (SRV-LEKTA-SVI-GEN), font, size and spacing are the verified rules of that
// package and `facultyRules` lists every rule of it with its status, so the
// editor can show the faculty's requirements (C-31). Without a profile or a
// package the answer is as before and has no `facultyRules`. citationStyle
// keeps its one value (a wider enum would break clients); the package's style
// is facultyRules.citationStyle.
//
// ARH-E5: student.assignment-format-rules-second.get is the same answer with the
// citation style that holds for the caller's work, any of the six. The first
// route keeps fpzg until the web client has moved on. The second gives the current
// setting for a submitted work too; student.assignment-format-rules-third.get gives a
// submitted work the style from the moment of submission (D-332).

/** The longest skeleton a template carries (the same bound as the work template). */
export const FORMAT_RULES_MAX_SECTIONS = 30;

const Count = Type.Integer({ minimum: 1, maximum: 1_000_000 });

/** The bounds of the faculty rules; server/domain/lekta/format.ts keeps the same. */
const FACULTY_RULES_MAX = 200;

const FacultyRule = closed({
  /** The id of the rule in the Lekta package. */
  ruleId: Type.String({ minLength: 1, maxLength: 120 }),
  /** The name of the rule as the package gives it. */
  label: Type.String({ minLength: 1, maxLength: 200 }),
  /** The area of the rule (format, structure, scope, citation, ...). */
  category: Type.String({ minLength: 1, maxLength: 40 }),
  /**
   * The required value as the package gives it: JSON (a text, number or flag, null where
   * the source states none, a list of allowed values with the preferred first, sections with
   * their terms, rules by level), at most 5 levels deep, 50 items in a list, 30 fields in an object, 500 characters
   * in a text and 8000 characters as JSON text (server/domain/lekta/format.ts).
   */
  value: Type.Unknown(),
  /** verified: confirmed in the faculty's source; unverified: not yet, shown as such. */
  status: Type.Union([Type.Literal("verified"), Type.Literal("unverified")]),
});

const FacultyRules = closed({
  /** The Lekta profile of the institution whose package this is. */
  profileId: Type.String({ minLength: 1, maxLength: 120, pattern: "^[a-z0-9]+(-[a-z0-9]+)*$" }),
  /** The version of the package. */
  packageVersion: Type.String({ pattern: "^\\d+\\.\\d+\\.\\d+$", maxLength: 40 }),
  /** The citation style of a verified rule of the package; null without one. */
  citationStyle: Type.Union([
    Type.String({ minLength: 1, maxLength: 40, pattern: "^[a-z0-9]+(-[a-z0-9]+)*$" }),
    Type.Null(),
  ]),
  /** The id of the faculty's title-page template (Lekta); null when it has none or none is unique. */
  titlePageTemplateId: Type.Optional(
    Type.Union([
      Type.String({ minLength: 1, maxLength: 120, pattern: "^[a-z0-9]+(-[a-z0-9]+)*$" }),
      Type.Null(),
    ]),
  ),
  /** The id of the faculty's declaration of authorship (Lekta); null as above. */
  declarationId: Type.Optional(
    Type.Union([
      Type.String({ minLength: 1, maxLength: 120, pattern: "^[a-z0-9]+(-[a-z0-9]+)*$" }),
      Type.Null(),
    ]),
  ),
  /** The lines of a table: of every row and column, or three (above, under the heading row, below). */
  tableLines: Type.Optional(Type.Union([Type.Literal("grid"), Type.Literal("three")])),
  /** Every rule of the package, verified or not, in the package's order. */
  rules: Type.Array(FacultyRule, { maxItems: FACULTY_RULES_MAX }),
});

export const FormatRules = closed({
  /** The lower word bound of the assignment; null leaves the end open. */
  wordMin: Type.Union([Count, Type.Null()]),
  /** The upper word bound of the assignment; null leaves the end open. */
  wordMax: Type.Union([Count, Type.Null()]),
  /** The fewest sources the work must cite; 0 when the assignment sets no minimum. */
  minSources: Type.Integer({ minimum: 0, maximum: 1000 }),
  /** The titles of the sections the work must have, in order; empty without a template. */
  requiredSections: Type.Array(Type.String({ minLength: 1, maxLength: 120 }), {
    maxItems: FORMAT_RULES_MAX_SECTIONS,
  }),
  citationStyle: Type.Literal("fpzg"),
  /** The font family of a verified rule of the package; null without one (Q-11). */
  font: Type.Union([Type.String({ minLength: 1, maxLength: 80 }), Type.Null()]),
  /** The font size in points of a verified rule of the package; null without one (Q-11). */
  size: Type.Union([Type.Number({ minimum: 6, maximum: 72 }), Type.Null()]),
  /** The line spacing as a multiple of the line of a verified rule of the package; null without one. */
  spacing: Type.Union([Type.Number({ minimum: 1, maximum: 3 }), Type.Null()]),
  /** The rules package of the institution's Lekta profile; absent without a profile or package (SRV-LEKTA-VEZA). */
  facultyRules: Type.Optional(FacultyRules),
});
export type FormatRules = Static<typeof FormatRules>;

export const FormatRulesV2 = closed({
  ...FormatRules.properties,
  /** The current style of the institution (catalogue key citation.style). */
  citationStyle: Type.Union(
    CITATION_STYLES.map((style) => Type.Literal(style)),
    {
      description:
        "The current setting of the institution (catalogue key citation.style), for a submitted work too; the style from the moment of submission is in student.assignment-format-rules-third.get.",
    },
  ),
});
export type FormatRulesV2 = Static<typeof FormatRulesV2>;

export const FormatRulesV3 = closed({
  ...FormatRules.properties,
  /** The style at the moment of submission, otherwise the current one of the institution. */
  citationStyle: Type.Union(
    CITATION_STYLES.map((style) => Type.Literal(style)),
    {
      description:
        "For a submitted work the style in force at the moment of submission, also after the institution changes the setting; otherwise (in progress, withdrawn or returned) the current setting of the institution (catalogue key citation.style); fpzg when none is set.",
    },
  ),
  printVersion: PrintVersion,
});
export type FormatRulesV3 = Static<typeof FormatRulesV3>;

export const studentAssignmentFormatRulesGet = defineRoute({
  id: "student.assignment-format-rules.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/format-rules",
  inventory: "app/api/student/assignments/[assignmentId]/format-rules/route.ts",
  access: "student_enrolled",
  summary:
    "The format rules the work on this assignment is checked against before submission: {wordMin, wordMax, minSources, requiredSections, citationStyle, font, size, spacing}. wordMin and wordMax are the word range of the current assignment version (null leaves that end open); requiredSections are the section titles of the template frozen on the assignment, in order, and empty when it uses none; citationStyle is the style of the template, fpzg without one; minSources is 0 because the assignment sets no minimum; font, size and spacing are null until the rules package is available. No query. The check built on these rules is advisory and never blocks a submission. An assignment of a course the caller is not a student of, a mentorship assignment, an unknown and a malformed id are the same 404 (C-23).",
  request: {
    params: closed({ assignmentId: Type.String({ minLength: 1 }) }),
    query: Type.Object({}, { maxProperties: 0 }),
  },
  responses: [
    {
      status: 200,
      description: "the format rules",
      body: FormatRules,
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

export const studentAssignmentFormatRulesV2Get = defineRoute({
  id: "student.assignment-format-rules-second.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/format-rules/v2",
  inventory: "app/api/student/assignments/[assignmentId]/format-rules/v2/route.ts",
  access: "student_enrolled",
  summary:
    "The answer of student.assignment-format-rules.get with the citation style that holds for the caller's work: citationStyle is one of the six styles of the catalogue key citation.style. It is the current setting of the institution, for a submitted work too, fpzg when none is set. No query. The check built on these rules is advisory and never blocks a submission. An assignment of a course the caller is not a student of, a mentorship assignment, an unknown and a malformed id are the same 404 (C-23).",
  request: {
    params: closed({ assignmentId: Type.String({ minLength: 1 }) }),
    query: Type.Object({}, { maxProperties: 0 }),
  },
  responses: [
    {
      status: 200,
      description: "the format rules",
      body: FormatRulesV2,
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

export const studentAssignmentFormatRulesV3Get = defineRoute({
  id: "student.assignment-format-rules-third.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/format-rules/v3",
  inventory: "app/api/student/assignments/[assignmentId]/format-rules/v3/route.ts",
  access: "student_enrolled",
  summary:
    "The answer of student.assignment-format-rules.get with the citation style that holds for the caller's work: citationStyle is one of the six styles of the catalogue key citation.style. For a submitted work it is the style in force at the moment of submission, also after the institution changes the setting; for a work in progress, withdrawn or returned it is the current setting of the institution; fpzg when none is set. No query. The check built on these rules is advisory and never blocks a submission. An assignment of a course the caller is not a student of, a mentorship assignment, an unknown and a malformed id are the same 404 (C-23).",
  request: {
    params: closed({ assignmentId: Type.String({ minLength: 1 }) }),
    query: Type.Object({}, { maxProperties: 0 }),
  },
  responses: [
    {
      status: 200,
      description: "the format rules",
      body: FormatRulesV3,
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

// ARH-E5 (D-332): the style of every submission of the caller, not only the one in force.
export const studentAssignmentSubmissionCitationStylesGet = defineRoute({
  id: "student.assignment-submission-citation-styles.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/submissions/citation-styles",
  inventory: "app/api/student/assignments/[assignmentId]/submissions/citation-styles/route.ts",
  access: "student_enrolled",
  summary:
    "The name of the citation style of every submission of the caller for the assignment, withdrawn and returned submissions too, the oldest first: the style in force at the moment of that submission, also after the institution changes the setting; fpzg when none was set then. An empty list when nothing was submitted. Only the caller's own submissions, for a team assignment those of the caller's team. An assignment of a course the caller is not a student of, an unknown and a malformed id are the same 404 (C-23).",
  request: { params: closed({ assignmentId: Type.String({ minLength: 1 }) }) },
  responses: [
    {
      status: 200,
      description: "the citation style of every submission",
      body: closed({
        submissions: Type.Array(
          closed({
            submissionId: Type.String({
              minLength: 1,
              description: "The submission, as in its receipt.",
            }),
            citationStyle: Type.Union(
              CITATION_STYLES.map((style) => Type.Literal(style)),
              {
                description:
                  "The style in force at the moment of this submission; fpzg when none was set then.",
              },
            ),
            printVersion: PrintVersion,
            apiVersion: SubmissionApiVersion,
            componentsSha256: SubmissionComponentsSha256,
          }),
          { description: "Every submission, withdrawn and returned too, the oldest first." },
        ),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const formatRulesRoutes = [
  studentAssignmentFormatRulesGet,
  studentAssignmentFormatRulesV2Get,
  studentAssignmentFormatRulesV3Get,
  studentAssignmentSubmissionCitationStylesGet,
] as const;
