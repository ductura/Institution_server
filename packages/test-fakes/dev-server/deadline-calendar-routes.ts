// NF-N-KAL-SRV: the deadline calendar of a teacher, in the dev fake server. As
// the database port: the assignments of the courses the caller teaches at
// their deadline, the current individual extension and late exception of each
// assignment (never a reason, a student or a count), within the days from to
// (UTC here; the real server counts Europe/Zagreb days). Earliest first, then
// by kind and assignment id. The dev state has no mentorship items.
import type { Operations } from "../../../server/contracts/generated/index.ts";

import type { Handlers } from "./server.ts";
import { courseTeachers } from "./state.ts";

type Item = Operations["teacher.deadline-calendar.get"]["success"]["body"]["items"][number];
const ORDER = ["assignment_due", "extension", "late_exception"];

export const DEADLINE_CALENDAR_HANDLERS: Handlers = {
  "teacher.deadline-calendar.get": ({ account, state, query }) => {
    if (account === null) return { error: "unauthorized" };
    const from = Date.parse(`${query.from}T00:00:00.000Z`);
    const to = Date.parse(`${query.to}T00:00:00.000Z`) + 86_400_000;
    if (!account.roles.includes("teacher")) return { error: "forbidden" };
    const items: Item[] = [];
    for (const assignment of state.assignments) {
      const course = state.courses.find((c) => c.id === assignment.courseId);
      if (course === undefined || !courseTeachers(course).includes(account.id)) continue;
      const common = {
        title: assignment.content.title,
        label: null,
        state: null,
        assignmentId: assignment.id,
        courseId: course.id,
        courseName: course.name,
        mentorshipId: null,
      };
      const at = (kind: Item["kind"], instant: string) => {
        const time = Date.parse(instant);
        if (time < from || time >= to) return;
        const day = new Date(time).toISOString().slice(0, 10);
        items.push({ kind, at: new Date(time).toISOString(), day, ...common });
      };
      at("assignment_due", assignment.content.dueAt);
      // The current one of each student (or of the whole assignment): the latest written.
      const current = <T extends { assignmentId: string; studentId: string | null }>(rows: T[]) => [
        ...new Map(
          rows.filter((r) => r.assignmentId === assignment.id).map((r) => [r.studentId ?? "", r]),
        ).values(),
      ];
      for (const row of current(state.deadlineExtensions)) at("extension", row.dueAt);
      for (const row of current(state.lateExceptions)) at("late_exception", row.untilAt);
    }
    const seen = new Set<string>();
    const unique = items.filter((item) => {
      const key = `${item.kind}|${item.at}|${item.assignmentId}`;
      return seen.has(key) ? false : (seen.add(key), true);
    });
    unique.sort(
      (a, b) =>
        a.at.localeCompare(b.at) ||
        ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) ||
        a.assignmentId.localeCompare(b.assignmentId),
    );
    return { status: 200, body: { items: unique } };
  },
};
