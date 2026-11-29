// FUN-ROKOVI-LJUSKA-SRV: the caller's nearest deadlines for the shell, in the
// dev fake server. As institution.upcoming_deadlines: a student reads the
// assignments of their courses without a submitted work, at the effective
// deadline, from the start of today (UTC here) on; a teacher of a course reads
// its assignments with submitted works, at the assignment's deadline (the dev
// state has no review marks). Coming deadlines first, nearest first, then past
// ones, latest first; at most `limit` (default 3).
import type { Operations } from "../../../server/contracts/generated/index.ts";

import type { Handlers } from "./server.ts";
import { courseTeachers } from "./state.ts";

type Item = Operations["profile.upcoming-deadlines.get"]["success"]["body"]["items"][number];

export const UPCOMING_DEADLINES_HANDLERS: Handlers = {
  "profile.upcoming-deadlines.get": ({ account, state, query, now }) => {
    if (account === null) return { error: "unauthorized" };
    const limit = query.limit === undefined ? 3 : Number(query.limit);
    const today = new Date(now.getTime());
    today.setUTCHours(0, 0, 0, 0);
    const items: Item[] = [];
    for (const assignment of state.assignments) {
      const course = state.courses.find((c) => c.id === assignment.courseId);
      if (course === undefined) continue;
      const { title, dueAt } = assignment.content;
      const common = {
        assignmentId: assignment.id,
        courseId: course.id,
        courseName: course.name,
        title,
      };
      const works = state.works.filter((w) => w.assignmentId === assignment.id);
      if (course.studentIds.includes(account.id)) {
        const submitted = works.some((w) => w.studentId === account.id && w.state === "submitted");
        const effective = state.deadlineExtensions.reduce((current, extension) => {
          if (extension.assignmentId !== assignment.id) return current;
          if (extension.studentId !== null && extension.studentId !== account.id) return current;
          return extension.dueAt > current ? extension.dueAt : current;
        }, dueAt);
        if (!submitted && Date.parse(effective) >= today.getTime()) {
          items.push({
            kind: "submission",
            ...common,
            dueAt: effective,
            extended: effective > dueAt,
          });
        }
      }
      if (courseTeachers(course).includes(account.id)) {
        const pendingCount = works.filter(
          (w) => w.state === "submitted" && course.studentIds.includes(w.studentId),
        ).length;
        if (pendingCount > 0) items.push({ kind: "review", ...common, dueAt, pendingCount });
      }
    }
    // Coming deadlines first, nearest first; then past ones (review only), latest first.
    const past = (item: Item) => Date.parse(item.dueAt) < today.getTime();
    items.sort((a, b) => {
      if (past(a) !== past(b)) return past(a) ? 1 : -1;
      if (a.dueAt !== b.dueAt) {
        return past(a) ? b.dueAt.localeCompare(a.dueAt) : a.dueAt.localeCompare(b.dueAt);
      }
      return a.assignmentId.localeCompare(b.assignmentId);
    });
    return { status: 200, body: { items: items.slice(0, limit) } };
  },
};
