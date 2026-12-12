import { facultyFormatOf, lektaPackageOf } from "../../../server/domain/index.ts";

import { pinsOf } from "./assignment-template-routes.ts";
import type { Handlers } from "./server.ts";

// SRV-V17-FORMAT-RULES: the format rules of an assignment on the dev fake server, composed as
// the real route does: the word range of the assignment, the skeleton frozen on it (none: no
// sections, fpzg), minSources 0 and the rules-package fields null (Q-11). The invented
// institution has no Lekta profile; SRV-PRAVILA-FAKULTETA: a student who chose another
// faculty's profile (student.work-rules.put, mode other) gets that profile's bundled package,
// as the real route does.
export const FORMAT_RULES_HANDLERS: Handlers = {
  "student.assignment-format-rules.get": ({ state, account, params, query }) => {
    if (account === null) return { error: "unauthorized" };
    if (Object.keys(query).length > 0) return { error: "invalid_input" };
    const assignment = state.assignments.find((a) => a.id === params.assignmentId.toLowerCase());
    const course = state.courses.find((c) => c.id === assignment?.courseId);
    if (assignment === undefined || !course?.studentIds.includes(account.id)) {
      return { error: "not_found" };
    }
    const frozen = pinsOf(state).get(assignment.id);
    const choice = state.workRules.get(`${assignment.id}:${account.id}`);
    const chosen = choice?.mode === "other" ? choice.profileId : null;
    const pkg = lektaPackageOf(chosen);
    const format = chosen === null || pkg === null ? null : facultyFormatOf(chosen, pkg);
    return {
      status: 200,
      body: {
        wordMin: assignment.content.wordMin,
        wordMax: assignment.content.wordMax,
        minSources: 0,
        requiredSections: frozen?.sections.map((section) => section.title) ?? [],
        citationStyle: "fpzg",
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
  },
};
