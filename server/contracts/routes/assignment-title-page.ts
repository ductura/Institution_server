import { Type, type Static } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

// ED-POCETNI-PAPIR-SRV: the values of the title page of the student's own work, for every
// assignment (with or without a work template, course or mentorship), and whether the Lekta
// package of the rules that apply to the work requires a title page. Additive: the frozen
// template (student.assignment-template.get) is unchanged. Database:
// app.read_assignment_title_page (20261225530000).

const WorkType = Type.Union(
  [
    ...["short_paper", "essay", "seminar_paper", "bachelor_thesis", "master_thesis"],
    ...["specialist_thesis", "doctoral_thesis"],
  ].map((value) => Type.Literal(value)),
);
const Name = Type.String({ minLength: 1, maxLength: 512 });

export const TitlePageValues = closed({
  /** The university of the institution's branding; null while none is set. */
  university: Type.Union([Name, Type.Null()]),
  /** The display name of the institution. */
  faculty: Name,
  /** The work type of the assignment's current version. */
  workType: WorkType,
  /** The current holder of the course, or the mentor of the mentorship; null without a name. */
  mentor: Type.Union([Name, Type.Null()]),
  /** The caller; null without a name. */
  author: Type.Union([Name, Type.Null()]),
  /** No source of the place exists yet. */
  place: Type.Null(),
  /** The year of the due date of the assignment's current version, Europe/Zagreb. */
  year: Type.Integer({ minimum: 1, maximum: 9999 }),
});
export type TitlePageValues = Static<typeof TitlePageValues>;

export const StudentAssignmentTitlePage = closed({
  titlePageValues: TitlePageValues,
  /** true only when the Lekta package of the work's rules confirms a title page as required. */
  titlePageRequired: Type.Boolean(),
});
export type StudentAssignmentTitlePage = Static<typeof StudentAssignmentTitlePage>;

export const studentAssignmentTitlePageGet = defineRoute({
  id: "student.assignment-title-page.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/title-page",
  inventory: "app/api/student/assignments/[assignmentId]/title-page/route.ts",
  access: "student",
  summary:
    "The student of the assignment (a student of its course, or the student of its running mentorship) reads the title page of the own work: {titlePageValues: {university, faculty, workType, mentor, author, place, year}, titlePageRequired}. The values come from the institution (university from its branding, faculty its display name), the assignment's current version (work type, the year of the due date in Europe/Zagreb), the course holder or the mentor and the caller; a missing name is null, and place is always null. titlePageRequired is true only when the Lekta package of the rules chosen for the work (the unit's, another profile, or none) confirms a title page among the required sections, otherwise false. Also for an assignment without a work template. No query. An assignment of a course the caller is not a student of, an ended mentorship, another student's mentorship, an unknown and a malformed id are the same 404 (C-23). Read-only.",
  request: {
    params: closed({ assignmentId: Type.String({ minLength: 1 }) }),
    query: Type.Object({}, { maxProperties: 0 }),
  },
  responses: [
    {
      status: 200,
      description: "the title page of the own work",
      body: StudentAssignmentTitlePage,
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

export const assignmentTitlePageRoutes = [studentAssignmentTitlePageGet] as const;
