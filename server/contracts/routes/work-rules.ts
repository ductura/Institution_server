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

// FAK-3-SRV, part 3 (attack plan Ductus#2098): where the guidelines of the work come from, or why
// there are none. Only the student's route has them: a teacher must not learn that the student chose.
export const WORK_RULES_SOURCES = ["student", "institution", "faculty", "none"] as const;
export const WORK_RULES_REASONS = [
  "free",
  "unavailable",
  "university",
  "no_unit",
  "no_profile",
  "offered",
  "study",
] as const;
const sources = WORK_RULES_SOURCES.map((source) => Type.Literal(source));

const WorkRulesInForce = closed({
  profileId: Type.Union([LektaProfileId, Type.Null()], {
    description: "The Lekta profile the work follows now; null: general rules.",
  }),
  source: Type.Union(sources, {
    description:
      "student: chosen by the student; institution: set by the institution; faculty: the faculty that runs the course; none: general rules.",
  }),
  reason: Type.Union([...WORK_RULES_REASONS.map((reason) => Type.Literal(reason)), Type.Null()], {
    description:
      "Why there are none, null when a profile holds. free: the student writes without them; unavailable: the chosen profile is no longer served; university: the university runs the course; no_unit: the faculty of the course is not known; no_profile: the faculty has none for this kind of work; offered: there are some the student may take; study: there are several to choose from.",
  }),
  confirmed: Type.Union([Type.Boolean(), Type.Null()], {
    description: "Whether every rule of the profile is confirmed in Lekta; null without one.",
  }),
  offered: Type.Array(LektaProfileId, {
    maxItems: 200,
    description:
      "The profiles of the faculty of the course for this kind of work (for an essay and a short paper those for a seminar paper), which the student may choose.",
  }),
});

const WorkRulesSubmitted = closed({
  source: Type.Union([...sources, Type.Null()]),
  reason: Type.Union([
    ...WORK_RULES_REASONS.map((reason) => Type.Literal(reason)),
    Type.Literal("not_computed"),
    Type.Null(),
  ]),
});

export const WorkRulesAnswer = closed({
  ...WorkRulesChoice.properties,
  inForce: Type.Optional(WorkRulesInForce),
  mayChoose: Type.Optional(
    Type.Boolean({
      description:
        "Whether the caller holds the choice. False for a member of a team whose document another member holds: the PUT then answers 404.",
    }),
  ),
  submitted: Type.Optional(
    Type.Union([WorkRulesSubmitted, Type.Null()], {
      description:
        "What the submission that holds recorded; null without one. Both null: submitted before this was recorded. not_computed: the guidelines could not be determined at the submission, so general rules hold.",
    }),
  ),
});
export type WorkRulesAnswer = Static<typeof WorkRulesAnswer>;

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
      description: "the choice, and the guidelines it leads to",
      body: WorkRulesAnswer,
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
