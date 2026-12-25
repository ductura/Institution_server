import { facultyFormatOf, lektaPackageOf } from "../../../server/domain/index.ts";

import { citationStyleOf, pinsOf } from "./assignment-template-routes.ts";
import type { Context, Handlers } from "./server.ts";
import { submissionIdsOf } from "./submission-withdrawal-routes.ts";

// SRV-V17-FORMAT-RULES: the format rules of an assignment on the dev fake server, composed as
// the real route does: the word range of the assignment, the skeleton frozen on it (none: no
// sections, fpzg), minSources 0 and the rules-package fields null (Q-11). The invented
// institution has no Lekta profile; SRV-PRAVILA-FAKULTETA: a student who chose another
// faculty's profile (student.work-rules.put, mode other) gets that profile's bundled package,
// as the real route does.
const formatRules = ({
  state,
  account,
  params,
  query,
}: Pick<
  Context<"student.assignment-format-rules.get">,
  "state" | "account" | "params" | "query"
>) => {
  if (account === null) return { error: "unauthorized" } as const;
  if (Object.keys(query).length > 0) return { error: "invalid_input" } as const;
  const assignment = state.assignments.find((a) => a.id === params.assignmentId.toLowerCase());
  const course = state.courses.find((c) => c.id === assignment?.courseId);
  if (assignment === undefined || !course?.studentIds.includes(account.id)) {
    return { error: "not_found" } as const;
  }
  const frozen = pinsOf(state).get(assignment.id);
  const choice = state.workRules.get(`${assignment.id}:${account.id}`);
  const chosen = choice?.mode === "other" ? choice.profileId : null;
  const pkg = lektaPackageOf(chosen);
  const format = chosen === null || pkg === null ? null : facultyFormatOf(chosen, pkg);
  return {
    status: 200 as const,
    body: {
      wordMin: assignment.content.wordMin,
      wordMax: assignment.content.wordMax,
      minSources: 0,
      requiredSections: frozen?.sections.map((section) => section.title) ?? [],
      citationStyle: "fpzg" as const,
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
              rules: format.rules,
            },
          }),
    },
  };
};

// ARH-E5: the later routes give the same answer with the style of the assignment's template.
// The fake keeps no history of submissions, so both read the style that holds now.
const styledFormatRules = (input: Parameters<typeof formatRules>[0]) => {
  const answer = formatRules(input);
  if ("error" in answer) return answer;
  const citationStyle = citationStyleOf(input.state, input.params.assignmentId);
  return { ...answer, body: { ...answer.body, citationStyle } };
};

const submissionCitationStyles = (input: Omit<Parameters<typeof formatRules>[0], "query">) => {
  if (input.account === null) return { error: "unauthorized" } as const;
  const answer = styledFormatRules({ ...input, query: {} });
  if ("error" in answer) return { error: "not_found" } as const;
  const { citationStyle } = answer.body;
  const submissions = submissionIdsOf(
    input.state,
    input.params.assignmentId.toLowerCase(),
    input.account.id,
  ).map((submissionId) => ({ submissionId, citationStyle }));
  return { status: 200 as const, body: { submissions } };
};

export const FORMAT_RULES_HANDLERS: Handlers = {
  "student.assignment-format-rules.get": formatRules,
  "student.assignment-format-rules-second.get": styledFormatRules,
  "student.assignment-format-rules-third.get": styledFormatRules,
  "student.assignment-submission-citation-styles.get": submissionCitationStyles,
};
