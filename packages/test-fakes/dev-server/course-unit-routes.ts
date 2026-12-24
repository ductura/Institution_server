// Which faculty (unit) runs a course, on the dev fake server (FAK-15-SRV:
// institution.admin-course-units.get and institution.admin-course-unit.put). The fake institution is
// a university of three invented units, so an administrator chooses among them or says the
// university runs the course; every seeded course is undecided. The real rules are
// institution.admin_set_course_unit (20261227493000) and institution.admin_course_units
// (20261227494000): a decided course is corrected only until the first submission in it.
import { isMergedAway } from "./course-openings-routes.ts";
import type { Handlers } from "./server.ts";
import type { Course, State } from "./state.ts";

const UNITS = [
  { unitId: "izmisljeni-ekonomski", name: "Izmišljeni ekonomski fakultet" },
  { unitId: "izmisljeni-filozofski", name: "Izmišljeni filozofski fakultet" },
  { unitId: "izmisljeni-tehnicki", name: "Izmišljeni tehnički fakultet" },
];
const byName = new Intl.Collator("hr");

const decided = (course: Course) => course.unitId !== undefined || course.runByUniversity === true;

function changeable(state: State, course: Course): boolean {
  const ids = state.assignments.filter((a) => a.courseId === course.id).map((a) => a.id);
  return (
    !decided(course) ||
    !state.works.some(
      (w) =>
        ids.includes(w.assignmentId) &&
        (w.submittedAt !== null || (w.submittedRevisions ?? []).length > 0),
    )
  );
}

export const COURSE_UNIT_HANDLERS: Handlers = {
  "institution.admin-course-units.get": ({ state, account, query }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    const [from, to] = query.academicYear.split("/").map(Number);
    if (to !== from! + 1) return { error: "invalid_input" };
    const courses = state.courses
      .filter((c) => c.academicYear === query.academicYear && !isMergedAway(state, c.id))
      .sort((a, b) => byName.compare(a.name, b.name) || (a.id < b.id ? -1 : 1))
      .map((c) => ({
        courseId: c.id,
        name: c.name,
        unitId: c.unitId ?? null,
        runByUniversity: c.runByUniversity === true,
        changeable: changeable(state, c),
      }));
    return {
      status: 200,
      body: { academicYear: query.academicYear, units: UNITS, universityMayRun: true, courses },
    };
  },
  "institution.admin-course-unit.put": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    const { unitId, runByUniversity } = body;
    if ((unitId === null) !== runByUniversity) return { error: "invalid_input" };
    const courseId = params.courseId.toLowerCase();
    const course = state.courses.find((c) => c.id === courseId);
    if (course === undefined) return { error: "not_found" };
    const same =
      (course.unitId ?? null) === unitId && (course.runByUniversity === true) === runByUniversity;
    if (!same && !changeable(state, course)) return { error: "conflict" };
    if (unitId !== null && !UNITS.some((u) => u.unitId === unitId)) {
      return { error: "invalid_input" };
    }
    if (unitId === null) delete course.unitId;
    else course.unitId = unitId;
    course.runByUniversity = runByUniversity;
    return { status: 200, body: { courseId, unitId, runByUniversity } };
  },
};
