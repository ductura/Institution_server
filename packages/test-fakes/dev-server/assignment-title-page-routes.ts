import type { Handlers } from "./server.ts";
import { INSTITUTION, type Account } from "./state.ts";

// ED-POCETNI-PAPIR-SRV: the title page of the student's own work, on the dev fake server. A
// student of the course reads the values (faculty the institution's name, mentor the course
// holder, author the caller, year of the due date in Europe/Zagreb); the fake keeps no branding,
// no Lekta profile and no mentorship assignments, so university is null and titlePageRequired
// false. The real rules are 20261225530000_assignment_title_page.sql.
const YEAR = new Intl.DateTimeFormat("en", { timeZone: "Europe/Zagreb", year: "numeric" });
const nameOf = (account: Account | undefined): string | null =>
  account === undefined ? null : `${account.givenName} ${account.familyName}`;

export const ASSIGNMENT_TITLE_PAGE_HANDLERS: Handlers = {
  "student.assignment-title-page.get": ({ state, account, params, query }) => {
    if (account === null) return { error: "unauthorized" };
    if (Object.keys(query).length > 0) return { error: "invalid_input" };
    const assignment = state.assignments.find((a) => a.id === params.assignmentId.toLowerCase());
    const course = state.courses.find((c) => c.id === assignment?.courseId);
    if (assignment === undefined || !course?.studentIds.includes(account.id)) {
      return { error: "not_found" };
    }
    const holder = state.accounts.find((a) => a.id === course.holderId);
    return {
      status: 200,
      body: {
        titlePageValues: {
          university: null,
          faculty: INSTITUTION.displayName,
          workType: assignment.content.workType,
          mentor: nameOf(holder),
          author: nameOf(account),
          place: null,
          year: Number(YEAR.format(new Date(assignment.content.dueAt))),
        },
        titlePageRequired: false,
      },
    };
  },
};
