// F4-PM2-R08-SRV: the accommodation mark of a work (D-50) in the dev fake
// server, a yes or no. The student of the assignment's course reads and sets
// their own until their work is submitted (409 conflict after); the holder of
// the course reads a student's mark. A group teacher and everyone else get
// 404, a student setting another's assignment 403, as on the real server.
import type { Operations } from "../../../server/contracts/generated/index.ts";
import type { Handlers } from "./server.ts";
import type { State } from "./state.ts";

// Keyed by a map that createState makes anew, so the reset (POST /__lazni/ponovno, which keeps the
// State object itself) clears every mark, as work-template-routes.ts does.
type Key = State["milestoneProgress"];
const MARKS = new WeakMap<Key, Map<string, readonly Kind[]>>();

// A mark maps to its kinds in canonical order ([] for a mark without a kind).
function marksOf(state: State): Map<string, readonly Kind[]> {
  let map = MARKS.get(state.milestoneProgress);
  if (map === undefined) {
    map = new Map();
    MARKS.set(state.milestoneProgress, map);
  }
  return map;
}

// NF-PRAVEDNOST: the closed list of kinds and the signals each explains.
type Mark = Required<Operations["student.accommodation.get"]["success"]["body"]>;
type Kind = Mark["kinds"][number];
type Signal = Mark["considerations"][number];

const KIND_CONSIDERATIONS = new Map<Kind, readonly Signal[]>([
  ["dictation", ["large_insertions", "uniform_rhythm"]],
  ["screen_reader", ["long_pauses", "many_revisions"]],
  ["dyslexia", ["long_pauses", "many_revisions"]],
  ["non_native_language", ["long_pauses", "many_revisions"]],
]);
const KINDS = [...KIND_CONSIDERATIONS.keys()];
const SIGNALS: readonly Signal[] = [
  "large_insertions",
  "uniform_rhythm",
  "long_pauses",
  "many_revisions",
];

function markOf(state: State, id: string): Mark {
  const kinds = marksOf(state).get(id);
  if (kinds === undefined) return { marked: false, kinds: [], considerations: [] };
  return {
    marked: true,
    kinds: [...kinds],
    considerations: SIGNALS.filter((signal) =>
      kinds.some((k) => KIND_CONSIDERATIONS.get(k)?.includes(signal)),
    ),
  };
}

const key = (assignmentId: string, studentId: string) => `${assignmentId}/${studentId}`;

function courseOf(state: State, assignmentId: string) {
  const assignment = state.assignments.find((a) => a.id === assignmentId.toLowerCase());
  const course = state.courses.find((c) => c.id === assignment?.courseId);
  return assignment !== undefined && course !== undefined ? { assignment, course } : null;
}

/** The assignment when `studentId` is a student of its course. */
function studentAssignment(state: State, assignmentId: string, studentId: string | undefined) {
  const found = courseOf(state, assignmentId);
  return found !== null && studentId !== undefined && found.course.studentIds.includes(studentId)
    ? found.assignment
    : null;
}

// Any submission locks the mark, also one withdrawn since (app.work_submission_requested).
function isSubmitted(state: State, assignmentId: string, studentId: string): boolean {
  return (
    state.works.some(
      (w) => w.assignmentId === assignmentId && w.studentId === studentId && w.submittedAt !== null,
    ) ||
    state.submissionWithdrawals.some(
      (w) => w.assignmentId === assignmentId && w.studentId === studentId,
    )
  );
}

export const WORK_ACCOMMODATION_HANDLERS: Handlers = {
  "student.accommodation.get": ({ state, account, params }) => {
    const assignment = studentAssignment(state, params.assignmentId, account?.id);
    if (assignment === null || account === null) return { error: "not_found" };
    return { status: 200, body: markOf(state, key(assignment.id, account.id)) };
  },
  "student.accommodation.put": ({ state, account, params, body }) => {
    const assignment = studentAssignment(state, params.assignmentId, account?.id);
    if (assignment === null || account === null) return { error: "forbidden" };
    if (isSubmitted(state, assignment.id, account.id)) return { error: "conflict" };
    const marks = marksOf(state);
    const id = key(assignment.id, account.id);
    if (!body.marked) marks.delete(id);
    else if (!marks.has(id)) marks.set(id, []);
    return { status: 200, body: markOf(state, id) };
  },
  "student.accommodation-kinds.put": ({ state, account, params, body }) => {
    const assignment = studentAssignment(state, params.assignmentId, account?.id);
    if (assignment === null || account === null) return { error: "forbidden" };
    const given: readonly Kind[] = body.kinds;
    if (given.some((k, i) => !KINDS.includes(k) || given.indexOf(k) !== i)) {
      return { error: "invalid_input" };
    }
    if (isSubmitted(state, assignment.id, account.id)) return { error: "conflict" };
    const id = key(assignment.id, account.id);
    marksOf(state).set(
      id,
      KINDS.filter((k) => given.includes(k)),
    );
    return { status: 200, body: markOf(state, id) };
  },
  "teacher.student-accommodation.get": ({ state, account, params }) => {
    const found = courseOf(state, params.assignmentId);
    const studentId = params.studentId.toLowerCase();
    if (
      found === null ||
      account === null ||
      found.course.holderId !== account.id ||
      !found.course.studentIds.includes(studentId)
    ) {
      return { error: "not_found" };
    }
    return { status: 200, body: markOf(state, key(found.assignment.id, studentId)) };
  },
};
