// TEH-54: what a submission was made of, in the dev fake server: the pictures of
// the submitted text, the drawings and the included research attachments. The
// fake has no trigger at the click: it fixes the list at the first read of a
// live submission, whose files cannot change, so a submission withdrawn before
// anyone read it has contents null, as one the real server does not know.
import { submissionContentsSha256, type SubmissionElement } from "../../../server/domain/index.ts";
import { submittedAttachmentsOf } from "./research-attachment-routes.ts";
import type { Handlers } from "./server.ts";
import type { State, Work } from "./state.ts";
import { studentAssignments } from "./student-routes.ts";
import { historyOf, teacherHistoryOf } from "./submission-withdrawal-routes.ts";
import { newestDrawingsOf } from "./work-drawing-routes.ts";

const LISTS = new WeakMap<State, Map<string, SubmissionElement[]>>();

function picturesOf(work: Work): SubmissionElement[] {
  const text = Buffer.from(work.submittedDocument ?? work.document, "base64").toString("utf8");
  const hashes = text.matchAll(/"attachmentSha256":\s*"([0-9a-f]{64})"/gu);
  return [...new Set([...hashes].map((match) => match[1]!))].map((sha256) => ({
    kind: "picture",
    name: null,
    version: 1,
    sha256,
  }));
}

function submissionsOf(state: State, assignmentId: string, studentId: string, own: boolean) {
  const lists = LISTS.get(state) ?? new Map<string, SubmissionElement[]>();
  LISTS.set(state, lists);
  const history = historyOf(state, assignmentId, studentId);
  const withdrawn = new Set(
    history.flatMap((event) => (event.kind === "withdrawal" ? [event.submissionId] : [])),
  );
  return history.flatMap((event) => {
    if (event.kind !== "submission") return [];
    const live = !withdrawn.has(event.submissionId);
    if (!live && !own) return [];
    const work = state.works.find(
      (w) => w.assignmentId === assignmentId && w.studentId === studentId,
    )!;
    if (live && !lists.has(event.submissionId)) {
      lists.set(event.submissionId, [
        ...picturesOf(work),
        ...newestDrawingsOf(state, work.documentId),
        ...submittedAttachmentsOf(state, work.documentId),
      ]);
    }
    const elements = lists.get(event.submissionId);
    return [
      {
        attempt: event.attempt,
        revision: event.revision,
        contents:
          elements === undefined
            ? null
            : { elements, listSha256: submissionContentsSha256(elements) },
      },
    ];
  });
}

export const SUBMISSION_CONTENTS_HANDLERS: Handlers = {
  "student.submission-contents.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = studentAssignments(state, account).find(
      (a) => a.id === params.assignmentId.toLowerCase(),
    );
    if (assignment === undefined) return { error: "not_found" };
    return {
      status: 200,
      body: { submissions: submissionsOf(state, assignment.id, account.id, true) },
    };
  },
  // The dev server has no assignment that hides the names.
  "teacher.submission-contents.get": (call) => {
    if (call.account === null) return { error: "unauthorized" };
    if (teacherHistoryOf(call) === null) return { error: "not_found" };
    const { assignmentId, studentId } = call.params;
    const submissions = submissionsOf(
      call.state,
      assignmentId.toLowerCase(),
      studentId.toLowerCase(),
      false,
    );
    return { status: 200, body: { submissions } };
  },
};
