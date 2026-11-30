// Copying the assignments of a course on the dev fake server (teacher.course-assignments-copy.post,
// FUN-KOPIJA-SRV): a teacher of both courses copies every assignment of the source course that is
// not a mentorship's into the target, ordered by deadline, title and id. Each copy is what
// teacher.assignment-copy.post makes (assignment-copy-routes.ts: version 1, the rubric and the
// milestones), under the key md5(requestKey || source id), with both dates moved by shiftDays
// calendar days of Europe/Zagreb (the local time of day stays). Every copy is checked before any is written, so a
// refusal writes nothing. The same key with the same arguments answers the same pairs; other
// arguments, or an assignment added to the source since, are 409. The real rules are
// institution.copy_course_assignments (20261221220000).
import { createHash } from "node:crypto";

import { planAssignmentCopy, shiftZagrebDays } from "./assignment-copy-routes.ts";
import type { Handlers } from "./server.ts";
import { teachesCourse, type State } from "./state.ts";

const MAX_COPIES = 100;

/**
 * Each course copy request by teacher and key: its arguments and the sources in order. Keyed by
 * the assignments array, which a reset of the state (POST /__lazni/ponovno) replaces; the State
 * object itself is kept (Codex on SRV#1148).
 */
const REQUESTS = new WeakMap<object, Map<string, { args: string; sourceIds: readonly string[] }>>();

/** The key of one copy, as the database derives it: md5(key || source id) read as a UUID. */
function copyKey(requestKey: string, sourceId: string): string {
  const hex = createHash("md5")
    .update(requestKey + sourceId)
    .digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const shifted = (instant: string, days: number) =>
  new Date(shiftZagrebDays(Date.parse(instant), days)).toISOString();

export const COURSE_COPY_HANDLERS: Handlers = {
  "teacher.course-assignments-copy.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const from = state.courses.find((c) => c.id === params.courseId.toLowerCase());
    const to = state.courses.find((c) => c.id === body.targetCourseId.toLowerCase());
    if (
      from === undefined ||
      to === undefined ||
      !teachesCourse(from, account) ||
      !teachesCourse(to, account)
    )
      return { error: "not_found" };
    if (from.id === to.id) return { error: "invalid_input" };
    const requestKey = body.requestKey.toLowerCase();
    const mentored = new Set(state.mentorships.map((m) => m.assignmentId));
    const sources = state.assignments
      .filter((a) => a.courseId === from.id && !mentored.has(a.id))
      .sort(
        (a, b) =>
          a.content.dueAt.localeCompare(b.content.dueAt) ||
          a.content.title.localeCompare(b.content.title) ||
          a.id.localeCompare(b.id),
      );
    if (sources.length > MAX_COPIES) return { error: "invalid_input" };
    let requests = REQUESTS.get(state.assignments);
    if (requests === undefined) REQUESTS.set(state.assignments, (requests = new Map()));
    const key = `${account.id}:${requestKey}`;
    const args = JSON.stringify([from.id, to.id, body.shiftDays]);
    const earlier = requests.get(key);
    if (
      earlier !== undefined &&
      (earlier.args !== args ||
        earlier.sourceIds.length !== sources.length ||
        earlier.sourceIds.some((id, i) => id !== sources[i]!.id))
    )
      return { error: "conflict" };
    const plans = [];
    for (const source of sources) {
      const plan = planAssignmentCopy(
        state,
        account.id,
        source,
        to,
        copyKey(requestKey, source.id),
        shifted(source.content.opensAt, body.shiftDays),
        shifted(source.content.dueAt, body.shiftDays),
      );
      if ("error" in plan) return { error: plan.error };
      plans.push({ sourceId: source.id, ...plan });
    }
    for (const plan of plans) plan.commit();
    requests.set(key, { args, sourceIds: sources.map((s) => s.id) });
    return {
      status: 201,
      body: { copies: plans.map(({ sourceId, id }) => ({ sourceId, id })) },
    };
  },
};
