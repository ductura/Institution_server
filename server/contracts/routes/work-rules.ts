import { Type, type Static } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

// SRV-PRAVILA-FAKULTETA (Ductus#2071, c.7655612767; ED-PRAVILA-FAKULTETA, Daniel 9. 12. 2026.):
// which rules the student's work on one assignment follows. unit: the rules of the student's own
// unit (the Lekta profile of the institution, as format-rules reads it); other: the rules of
// another faculty's Lekta profile, named by profileId; free: no faculty rules. The default is
// unit. Only the student of the work stores and changes the choice; a teacher cannot set or lock
// it (Daniel 9. 12.). student.assignment-format-rules.get follows the stored choice: the rules
// themselves stay where they are (SRV-LEKTA-VEZA), no new source.

export const WORK_RULES_MODES = ["unit", "other", "free"] as const;
export const WorkRulesMode = Type.Union([
  Type.Literal("unit"),
  Type.Literal("other"),
  Type.Literal("free"),
]);

/** A Lekta profile id of the catalogue (server/domain/settings/lekta-profiles.ts). */
export const LektaProfileId = Type.String({
  minLength: 1,
  maxLength: 120,
  pattern: "^[a-z0-9]+(-[a-z0-9]+)*$",
});

export const WorkRulesChoice = closed({
  mode: WorkRulesMode,
  /** The chosen Lekta profile for other; null for unit and free. */
  profileId: Type.Union([LektaProfileId, Type.Null()]),
});
export type WorkRulesChoice = Static<typeof WorkRulesChoice>;

export const WorkRulesChoiceInput = closed({
  mode: WorkRulesMode,
  /** Required for other, absent or null for unit and free. */
  profileId: Type.Optional(Type.Union([LektaProfileId, Type.Null()])),
});
export type WorkRulesChoiceInput = Static<typeof WorkRulesChoiceInput>;

const params = closed({ assignmentId: Type.String({ minLength: 1 }) });
const READ_ERRORS = [
  error(401, "unauthorized"),
  error(404, "not_found"),
  error(503, "unavailable"),
] as const;

export const studentWorkRulesGet = defineRoute({
  id: "student.work-rules.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/work-rules",
  inventory: "app/api/student/assignments/[assignmentId]/work-rules/route.ts",
  access: "student_enrolled",
  summary:
    "Which rules the caller's work on this assignment follows: {mode, profileId}. unit (the default, also while nothing is stored) is the rules of the caller's own unit, other the rules of the Lekta profile profileId, free no faculty rules. Only the student of the work reads it; a teacher, a mentor, another student, an unknown and a malformed id are the same 404 (C-23).",
  request: { params },
  responses: [
    {
      status: 200,
      description: "the choice",
      body: WorkRulesChoice,
      headers: ["cache-control"],
    },
  ],
  errors: READ_ERRORS,
});

export const studentWorkRulesPut = defineRoute({
  id: "student.work-rules.put",
  method: "PUT",
  path: "/api/v1/student/assignments/{assignmentId}/work-rules",
  inventory: "app/api/student/assignments/[assignmentId]/work-rules/route.ts",
  access: "student_enrolled",
  summary:
    "Stores or changes which rules the caller's work on this assignment follows. other needs a profileId of the Lekta catalogue; unit and free take none. Only the student of the work changes it, and no teacher can set or lock it; anybody else, an unknown and a malformed id are the same 404 (C-23). A mode with a profile it does not take, or a profile outside the catalogue, is 422.",
  request: {
    params,
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: WorkRulesChoiceInput,
  },
  responses: [{ status: 200, description: "the stored choice", body: WorkRulesChoice }],
  errors: [
    ...MUTATION_GUARD,
    ...READ_ERRORS,
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
  ],
});

export const workRulesRoutes = [studentWorkRulesGet, studentWorkRulesPut] as const;
