// SRV-V17-FORMAT-RULES: the HTTP edge of student.assignment-format-rules.get. The rules are
// composed, not stored: the word range from the reader of the assignment requirements (SRV-22)
// and the skeleton and citation style from the template frozen on the assignment
// (SRV-V17-TEMPLATE-ASSIGN). Who may read is the database's (a student of the course); the
// caller comes from the session, the assignment from the path. A malformed, foreign or unknown
// id is the same 404 (C-23); a query is 422; an answer outside the contract, or a throw, is 503
// and the throw is reported. SRV-LEKTA-VEZA: font, size, spacing and facultyRules come from the
// rules package of the institution's Lekta profile, read after the word range.
// ARH-E5: the v2 route is the same answer with the citation style the database
// resolves as current; the first route keeps the style of the template. The v3 route
// (D-332) gives a submitted work the style and the faculty's rules of the moment of its submission.
// The submission styles route (D-332) names the style of every submission of the caller.
import { Value } from "@sinclair/typebox/value";

import {
  studentAssignmentFormatRulesGet,
  studentAssignmentFormatRulesV2Get,
  studentAssignmentFormatRulesV3Get,
  studentAssignmentSubmissionCitationStylesGet,
  type FormatRules,
} from "../../contracts/index.ts";
import {
  createAssignmentTemplate,
  createMySubmissionStateReader,
  readAssignmentCitationStyle,
  readAssignmentSubmissionCitationStyles,
  readAssignmentSubmittedCitationStyle,
  readFacultyFormat,
  readSubmittedFacultyFormat,
  type LektaRulesOf,
  type AssignmentTemplate,
  type FacultyFormat,
  type MySubmissionStateReader,
  type CitationStyleOutcome,
  type PrintVersion,
  type SubmissionCitationStyle,
  type SubmittedCitationStyleOutcome,
  type WithActor,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";
import { reportServerError, requestIdOf, sendJson, sendProblem, type Route } from "../index.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const UNAUTHENTICATED = "MY_SUBMISSION_STATE_UNAUTHENTICATED";
const NOT_FOUND = "MY_SUBMISSION_STATE_NOT_FOUND";

type Answer = { status: 200; body: FormatRules } | { status: 401 | 404 | 422 | 503 };

/** The rules package of the institution's Lekta profile (SRV-LEKTA-VEZA), or null without one. */
export type FacultyFormatReader = (
  token: string,
  assignmentId: string,
) => Promise<FacultyFormat | null>;

const NO_PACKAGE: FacultyFormatReader = async () => null;

/** The rules of `assignmentId` for the session behind `token`. */
export async function readFormatRules(
  requirements: MySubmissionStateReader,
  template: AssignmentTemplate,
  token: string,
  assignmentId: string,
  faculty: FacultyFormatReader = NO_PACKAGE,
): Promise<Answer> {
  // The word range is read first: it is the one read that tells a student of the course from
  // anyone else, so a foreign assignment never reaches the template.
  const range = await requirements.requirements(token, assignmentId);
  if (!range.ok) {
    if (range.error.code === UNAUTHENTICATED) return { status: 401 };
    if (range.error.code === NOT_FOUND) return { status: 404 };
    return { status: 503 };
  }
  const frozen = await template.read(token, assignmentId);
  let requiredSections: string[] = [];
  switch (frozen.status) {
    case "found":
      requiredSections = frozen.template.sections.map((section) => section.title);
      break;
    case "unauthorized":
      return { status: 401 };
    case "invalid_input":
      return { status: 503 };
    default:
      // no_template, not_found (a mentorship assignment) and conflict (not reachable): no
      // skeleton, the other rules still stand.
      break;
  }
  // SRV-LEKTA-VEZA: read only after the word range has shown a student of the course (C-23).
  const format = await faculty(token, assignmentId);
  return {
    status: 200,
    body: {
      wordMin: range.value.wordMin,
      wordMax: range.value.wordMax,
      minSources: 0,
      requiredSections,
      citationStyle: frozen.status === "found" ? frozen.template.citationStyle : "fpzg",
      font: format?.font ?? null,
      size: format?.size ?? null,
      spacing: format?.spacing ?? null,
      ...(format === null
        ? {}
        : {
            facultyRules: {
              profileId: format.profileId,
              packageVersion: format.packageVersion,
              citationStyle: format.citationStyle,
              titlePageTemplateId: format.titlePageTemplateId,
              declarationId: format.declarationId,
              tableLines: format.tableLines,
              rules: format.rules,
            },
          }),
    },
  };
}

type AnswerV2 =
  | {
      status: 200;
      body: Omit<FormatRules, "citationStyle"> & {
        citationStyle: string;
        printVersion?: PrintVersion;
      };
    }
  | Exclude<Answer, { status: 200 }>;

type StylesAnswer =
  | { status: 200; body: { submissions: readonly SubmissionCitationStyle[] } }
  | { status: 401 | 404 };

const PROBLEM = {
  401: "unauthorized",
  404: "not_found",
  422: "invalid_input",
  503: "unavailable",
} as const;

/** `rulesOf` is the bundled Lekta catalogue with its history; tests may pass another. */
export function createFormatRulesRoutesFor(
  main: { withActor: WithActor },
  rulesOf?: LektaRulesOf,
): Route[] {
  const requirements = createMySubmissionStateReader(main.withActor);
  const template = createAssignmentTemplate(main.withActor);
  const faculty: FacultyFormatReader = (token, id) =>
    readFacultyFormat(main.withActor, token, id, rulesOf);
  // LEKTA-PRAVILA-PRI-PREDAJI: only v3 keeps the rules of the submission, as its style.
  const submittedFaculty: FacultyFormatReader = (token, id) =>
    readSubmittedFacultyFormat(main.withActor, token, id, rulesOf);
  const read = (token: string, assignmentId: string, format = faculty) =>
    readFormatRules(requirements, template, token, assignmentId, format);
  const rulesWith =
    (
      readStyle: (
        ...asked: Parameters<typeof readAssignmentCitationStyle>
      ) => Promise<CitationStyleOutcome | SubmittedCitationStyleOutcome>,
      format = faculty,
    ) =>
    async (token: string, assignmentId: string): Promise<AnswerV2> => {
      const answer = await read(token, assignmentId, format);
      if (answer.status !== 200) return answer;
      // Read only after the word range has shown a student of the course (C-23).
      const style = await readStyle(main.withActor, token, assignmentId);
      if (style.status === "unauthenticated") return { status: 401 };
      if (style.status === "not_found") return { status: 404 };
      const { citationStyle } = style;
      const printed = "printVersion" in style ? { printVersion: style.printVersion } : {};
      return { status: 200, body: { ...answer.body, citationStyle, ...printed } };
    };
  const submissionStyles = async (token: string, assignmentId: string): Promise<StylesAnswer> => {
    const read = await readAssignmentSubmissionCitationStyles(main.withActor, token, assignmentId);
    if (read.status === "unauthenticated") return { status: 401 };
    if (read.status === "not_found") return { status: 404 };
    return { status: 200, body: { submissions: read.submissions } };
  };
  const route = (
    contract:
      | typeof studentAssignmentFormatRulesGet
      | typeof studentAssignmentFormatRulesV2Get
      | typeof studentAssignmentFormatRulesV3Get
      | typeof studentAssignmentSubmissionCitationStylesGet,
    read: (token: string, assignmentId: string) => Promise<AnswerV2 | StylesAnswer>,
  ): Route => {
    const success = contract.responses[0];
    return {
      contract,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const target = request.url ?? "";
        const queryAt = target.indexOf("?");
        // The submission styles route declares no query, so it ignores one.
        const closedQuery = "query" in contract.request;
        if (
          closedQuery &&
          queryAt >= 0 &&
          new URLSearchParams(target.slice(queryAt + 1)).size > 0
        ) {
          return sendProblem(response, 422, "invalid_input");
        }
        const sent = params?.assignmentId ?? "";
        if (!UUID.test(sent)) return sendProblem(response, 404, "not_found");
        try {
          const answer = await read(token, sent.toLowerCase());
          if (answer.status !== 200) {
            return sendProblem(response, answer.status, PROBLEM[answer.status]);
          }
          if (Value.Check(success.body, answer.body)) return sendJson(response, 200, answer.body);
          reportServerError(
            "route",
            new Error("answer outside the contract"),
            requestIdOf(response),
            contract.id,
          );
        } catch (error) {
          reportServerError("route", error, requestIdOf(response), contract.id);
        }
        return sendProblem(response, 503, "unavailable");
      },
    };
  };
  return [
    route(studentAssignmentFormatRulesGet, (token, id) => read(token, id)),
    route(studentAssignmentFormatRulesV2Get, rulesWith(readAssignmentCitationStyle)),
    route(
      studentAssignmentFormatRulesV3Get,
      rulesWith(readAssignmentSubmittedCitationStyle, submittedFaculty),
    ),
    route(studentAssignmentSubmissionCitationStylesGet, submissionStyles),
  ];
}
