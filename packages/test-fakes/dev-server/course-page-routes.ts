// KOL-SRV-MODEL: the course page of a student in the dev fake server. Only a student who is a member
// of the course reads it; a teacher, another student, an unknown and a malformed id read the same 404.
// The fake knows no course metadata besides the semester and ECTS a test may set on the course's
// profile (every other such field is null, hours [], links null); passingRules are the rules a teacher
// of the course saved through teacher.course-passing-rules.put (null when none), and the assignments
// are the rows of student.my-assignments.get of that course.
import type { Handlers } from "./server.ts";
import { STUDENT_HANDLERS } from "./student-routes.ts";
import { storedPassingRules } from "./teacher-course-passing-rules-routes.ts";

export const COURSE_PAGE_HANDLERS: Handlers = {
  "student.course.get": (ctx) => {
    const { state, account, params } = ctx;
    if (account === null) return { error: "unauthorized" };
    const id = params.courseId.toLowerCase();
    const course = state.courses.find((c) => c.id === id);
    if (course === undefined || !course.studentIds.includes(account.id))
      return { error: "not_found" };
    const rows = STUDENT_HANDLERS["student.my-assignments.get"]?.({
      ...ctx,
      params: {},
    } as never);
    const all =
      rows !== undefined && "status" in rows && rows.status === 200
        ? (rows.body as { assignments: { courseId: string }[] }).assignments
        : [];
    return {
      status: 200,
      body: {
        course: {
          courseId: course.id,
          name: course.name,
          academicYear: course.academicYear,
          ects: course.profile?.ects ?? null,
          semester: course.profile?.semester ?? null,
          status: null,
          holder: null,
          hours: [],
          links: { syllabus: null, merlin: null, studomat: null, examTerms: null },
          source: null,
          retrievedAt: null,
        },
        assignments: all.filter((a) => a.courseId === course.id),
        passingRules: storedPassingRules(state, course.id),
      },
    } as never;
  },
};
