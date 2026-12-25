import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

// FAK-15-SRV (ductura/.github docs/plan/FAKULTET-AUTOMATSKI.md, decisions O3, O4 and O6; attack
// plan Ductus#2080): which faculty (unit) runs a course. The institution's administrator reads it
// for the courses of a year and sets or corrects it. A course of an institution that is one faculty
// has it from the start; at a university of several units an administrator says which, or that the
// university runs the course itself, which is not the same as nobody having decided yet.
// Database: 20261227493000 and 20261227494000.

const LowerUuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
const AcademicYear = Type.String({ pattern: "^[0-9]{4}/[0-9]{4}(?![\\s\\S])" });
/** An id of server/domain/faculty-directory, as the database keeps it. */
export const UnitId = Type.String({
  minLength: 1,
  maxLength: 120,
  pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*(?![\\s\\S])",
});
const Label = Type.String({ minLength: 1 });
const unitFields = {
  /** Null with runByUniversity false: nobody has decided yet. */
  unitId: Type.Union([UnitId, Type.Null()]),
  /** The university runs the course itself; unitId is then null. */
  runByUniversity: Type.Boolean(),
};

export const adminCourseUnitsGet = defineRoute({
  id: "institution.admin-course-units.get",
  method: "GET",
  path: "/api/v1/institution/admin/course-units",
  inventory: "app/api/institution/admin/course-units/route.ts",
  access: "institution_admin",
  summary:
    "Which faculty (unit) runs each course of the session's institution in one academic year (exactly one academicYear=YYYY/YYYY, the second year the first plus one), for its administrator: the courses by name (hr collation), then id, a course merged into another left out. unitId is the unit; runByUniversity says the university runs the course itself; neither (null and false) says nobody has decided yet. changeable says whether institution.admin-course-unit.put would still take another value: always for an undecided course, for a decided one until the first submission in it, a withdrawn one included. units are the units to choose from, by name, and universityMayRun says whether the university itself may be chosen (only where the institution is a university of several units). Both are empty and false where the directory of faculties does not know the institution. Any other query is 422; anyone who is not a confirmed administrator is 403.",
  request: { query: closed({ academicYear: AcademicYear }) },
  responses: [
    {
      status: 200,
      description: "the courses, possibly none, and the units an administrator may choose",
      body: closed({
        academicYear: AcademicYear,
        units: Type.Array(closed({ unitId: UnitId, name: Label })),
        universityMayRun: Type.Boolean(),
        courses: Type.Array(
          closed({
            courseId: LowerUuid,
            name: Label,
            ...unitFields,
            changeable: Type.Boolean(),
          }),
        ),
      }),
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

/** Either a unit with runByUniversity false, or null with true; another pairing is the route's 422. */
export const CourseUnitInput = closed(unitFields);

export const adminCourseUnitPut = defineRoute({
  id: "institution.admin-course-unit.put",
  method: "PUT",
  path: "/api/v1/institution/admin/courses/{courseId}/unit",
  inventory: "app/api/institution/admin/courses/[courseId]/unit/route.ts",
  access: "institution_admin",
  summary:
    "A confirmed administrator says which faculty (unit) runs a course of their institution, exactly {unitId, runByUniversity}, at most 1 KiB: a unit of the institution with runByUniversity false, or null with true for a course the university runs itself (only at a university of several units). A decided course is never made undecided: null with false, a unit with true and a unit of another institution are 422. An undecided course can be decided at any time; a decided one is corrected only until the first submission in it, a withdrawn one included, and after that is 409. The same value again answers the same and leaves no second record. Every change is in the audit trail with who made it. A course of another institution, an unknown and a malformed id are the same 404. Anyone who is not a confirmed administrator is 403. Success follows the database commit.",
  request: {
    params: closed({ courseId: Type.String({ minLength: 1 }) }),
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: CourseUnitInput,
  },
  responses: [
    {
      status: 200,
      description: "the course and who runs it",
      body: closed({ courseId: LowerUuid, ...unitFields }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

export const courseUnitRoutes = [adminCourseUnitsGet, adminCourseUnitPut] as const;
