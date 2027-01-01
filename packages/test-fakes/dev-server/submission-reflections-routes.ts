// EF-14: a student's reflection on one submission, in the dev fake server: one of a submission, never
// changed, with the comment threads of that work it answers. The student sees that of a withdrawn
// submission too, the teacher does not.
import { requestKeyOf } from "./request-key.ts";
import type { Handlers } from "./server.ts";
import type { State } from "./state.ts";
import { ownAssignment } from "./student-routes.ts";
import { historyOf, teacherHistoryOf } from "./submission-withdrawal-routes.ts";

type Reflection = {
  readonly attempt: number;
  readonly revision: number;
  readonly text: string;
  readonly threadIds: string[];
};
/** By submission. */
const REFLECTIONS = new WeakMap<State, Map<string, Reflection>>();

function submissionsOf(state: State, assignmentId: string, studentId: string) {
  const history = historyOf(state, assignmentId, studentId);
  const withdrawn = new Set(
    history.flatMap((event) => (event.kind === "withdrawal" ? [event.submissionId] : [])),
  );
  return history.flatMap((event) =>
    event.kind === "submission" ? [{ ...event, live: !withdrawn.has(event.submissionId) }] : [],
  );
}

function reflectionsOf(state: State, assignmentId: string, studentId: string, own: boolean) {
  return submissionsOf(state, assignmentId, studentId).flatMap(({ submissionId, live }) => {
    const kept = live || own ? REFLECTIONS.get(state)?.get(submissionId) : undefined;
    return kept === undefined ? [] : [kept];
  });
}

export const SUBMISSION_REFLECTION_HANDLERS: Pick<
  Handlers,
  | "student.submission-reflections.get"
  | "student.submission-reflection.post"
  | "teacher.submission-reflections.get"
> = {
  "student.submission-reflections.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = ownAssignment(state, account, params.assignmentId);
    if (assignment === undefined) return { error: "not_found" };
    return {
      status: 200,
      body: { reflections: reflectionsOf(state, assignment.id, account.id, true) },
    };
  },
  "student.submission-reflection.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = ownAssignment(state, account, params.assignmentId);
    if (assignment === undefined) return { error: "not_found" };
    const { submissionId, text, threadIds, requestKey } = body;
    const all = REFLECTIONS.get(state) ?? new Map<string, Reflection>();
    REFLECTIONS.set(state, all);
    const key = requestKeyOf(state, account.id, "student.submission-reflection.post", requestKey, [
      assignment.id,
      submissionId,
      text,
      threadIds,
    ]);
    if (key.use === "other") return { error: "conflict" };
    const repeated = key.outcomeId === null ? undefined : all.get(key.outcomeId);
    if (repeated !== undefined) return { status: 201, body: repeated };
    const submission = submissionsOf(state, assignment.id, account.id).find(
      (s) => s.submissionId === submissionId && s.live,
    );
    if (submission === undefined) return { error: "not_found" };
    const work = state.works.find(
      (w) => w.assignmentId === assignment.id && w.studentId === account.id,
    );
    const threads = new Set(
      state.comments.filter((c) => c.documentId === work?.documentId).map((c) => c.threadId),
    );
    if (!threadIds.every((id) => threads.has(id))) return { error: "invalid_input" };
    if (all.has(submissionId)) return { error: "conflict" };
    const { attempt, revision } = submission;
    const reflection = { attempt, revision, text, threadIds };
    all.set(submissionId, reflection);
    key.remember(submissionId);
    return { status: 201, body: reflection };
  },
  // The dev server has no assignment that hides the names.
  "teacher.submission-reflections.get": (call) => {
    if (call.account === null) return { error: "unauthorized" };
    if (teacherHistoryOf(call) === null) return { error: "not_found" };
    const { assignmentId, studentId } = call.params;
    const reflections = reflectionsOf(
      call.state,
      assignmentId.toLowerCase(),
      studentId.toLowerCase(),
      false,
    );
    return { status: 200, body: { reflections } };
  },
};
