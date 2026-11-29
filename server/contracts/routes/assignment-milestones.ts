import { Type, type Static } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";
import { END } from "./teacher.ts";
import { WorkMilestoneId } from "./work-milestones.ts";

// FUN-PLANER-SRV (meduroci-zadatka-ruta; Ductus#2063): the teacher of a course sets the
// milestones (interim deadlines) of a course assignment. The rules are the database's
// (20261221140000_assignment_milestones.sql, FUN-PLANER-BAZA): only the teacher of the course
// of a course assignment reads and replaces the list; a student, a teacher of another course
// or institution, the mentor of a mentorship assignment (whose milestones stay with
// work.milestone-plan.*), an unknown and a malformed assignment id all read the same 404
// (C-23). The students of the assignment read the result at once through work.milestones.get
// and work.milestone-states.get. These milestones are deadlines only: nobody approves them,
// so work.milestones.submit.post answers its existing 409 for them (its summary is unchanged:
// contracts:breaking counts a changed summary as breaking, so the 409 is told here and in
// docs/contracts/assignment-milestones-v1.md). The approval of a stage by a teacher
// comes later (FUN-ETAPE-PREDAJA-SRV) as a new optional field of AssignmentMilestone, which
// is not a breaking change (server/contracts/breaking.ts). Identity and institution are never
// in the request: the session decides.

/** The most milestones of one assignment. */
export const ASSIGNMENT_MILESTONES_MAX = 20;
export const ASSIGNMENT_MILESTONE_TITLE_MAX = 200;
export const ASSIGNMENT_MILESTONE_DESCRIPTION_MAX = 2000;

const AssignmentId = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
/** What the server answers: the instant as Date.toISOString writes it, in UTC. */
const InstantOut = Type.String({
  pattern: `^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z${END}`,
});
/** What the client sends: an instant with its offset, never a local time or a word. */
const InstantIn = Type.String({
  pattern: `^\\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\\d|3[01])T(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d{1,3})?(?:Z|[+-](?:[01]\\d|2[0-3]):[0-5]\\d)${END}`,
});
const Title = Type.String({ minLength: 1, maxLength: ASSIGNMENT_MILESTONE_TITLE_MAX });
const Description = Type.String({ maxLength: ASSIGNMENT_MILESTONE_DESCRIPTION_MAX });

/** One milestone as the teacher reads it; description is "" when none was given. */
export const AssignmentMilestone = closed({
  id: WorkMilestoneId,
  title: Title,
  description: Description,
  dueAt: InstantOut,
});
export type AssignmentMilestone = Static<typeof AssignmentMilestone>;

/** The list in its order; the position of a milestone is its place in the array. */
export const AssignmentMilestones = closed({
  milestones: Type.Array(AssignmentMilestone, { maxItems: ASSIGNMENT_MILESTONES_MAX }),
});
export type AssignmentMilestones = Static<typeof AssignmentMilestones>;

/** One milestone as the teacher sends it: with the id of a kept one, without it for a new one. */
export const AssignmentMilestoneInput = closed({
  id: Type.Optional(WorkMilestoneId),
  title: Title,
  description: Type.Optional(Description),
  dueAt: InstantIn,
});
export type AssignmentMilestoneInput = Static<typeof AssignmentMilestoneInput>;

export const AssignmentMilestonesInput = closed({
  milestones: Type.Array(AssignmentMilestoneInput, { maxItems: ASSIGNMENT_MILESTONES_MAX }),
});
export type AssignmentMilestonesInput = Static<typeof AssignmentMilestonesInput>;

const params = closed({ assignmentId: AssignmentId });
const WHO =
  "Only the teacher of the course of a course assignment: a student, a teacher of another course or another institution, the mentor of a mentorship assignment, an unknown and a malformed assignment id all read the same 404.";

export const teacherAssignmentMilestonesGet = defineRoute({
  id: "teacher.assignment-milestones.get",
  method: "GET",
  path: "/api/v1/teacher/assignments/{assignmentId}/milestones",
  inventory: "app/api/teacher/assignments/[assignmentId]/milestones/route.ts",
  access: "course_teacher",
  summary: `The milestones (interim deadlines) of a course assignment in their order: {milestones}, each {id, title, description, dueAt}; an empty list while none is set. ${WHO}`,
  request: { params },
  responses: [
    {
      status: 200,
      description: "the milestones of the assignment",
      body: AssignmentMilestones,
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const teacherAssignmentMilestonesPut = defineRoute({
  id: "teacher.assignment-milestones.put",
  method: "PUT",
  path: "/api/v1/teacher/assignments/{assignmentId}/milestones",
  inventory: "app/api/teacher/assignments/[assignmentId]/milestones/route.ts",
  access: "course_teacher",
  summary: `Replaces the whole list of milestones of a course assignment: exactly {milestones}, at most 64 KiB, sent as application/json. Up to ${ASSIGNMENT_MILESTONES_MAX} of {id?, title, description?, dueAt}, in their new order: an id keeps a milestone of this assignment (an unknown id, one of another assignment or one id twice is 422), no id adds one, a milestone left out is removed with its deadlines per work. A title of 1 to ${ASSIGNMENT_MILESTONE_TITLE_MAX} characters, not blank; a description up to ${ASSIGNMENT_MILESTONE_DESCRIPTION_MAX}; dueAt an instant with its offset, not before the previous one and inside the open period of the assignment (422 otherwise). Removing a milestone some work submitted or has a state for is 409 and changes nothing. The answer is the new list. The students of the assignment see it at once in work.milestones.get; such a milestone is a deadline only, nobody approves it, so work.milestones.submit.post answers 409 conflict for it. ${WHO}`,
  request: {
    params,
    contentType: "application/json",
    maxBodyBytes: 65536,
    body: AssignmentMilestonesInput,
  },
  responses: [
    {
      status: 200,
      description: "the new list",
      body: AssignmentMilestones,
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
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

export const assignmentMilestonesRoutes = [
  teacherAssignmentMilestonesGet,
  teacherAssignmentMilestonesPut,
] as const;
