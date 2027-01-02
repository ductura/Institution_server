// Dizajn 1.1: the confirmation code of one submission of the caller, for the
// receipt PDF of the portable record and of the submission package, so their
// PDF is the same bytes as student.receipt-pdf.get gives. Both reads are the
// ones that route uses, under the same session: the code through
// app.my_submission_confirmation_code, then the state through
// app.my_submission_state. The code is of the submission live at its read,
// chosen by assignment, not by submission; it is this submission's only when
// the state shows this submission's bound receipt both before and after it:
// withdrawal is final, so a submission live at both reads was live at the
// read of the code between them (showsReceiptOf). A submission that is not the live
// one under the session (withdrawn, or its student no longer in the course,
// where both reads answer not_found) has no code to carry: its PDF is the one
// without a code, as before Dizajn 1.1, so the record is not lost. A read
// that fails, or a live bound receipt without its code, is a closed refusal,
// never a PDF quietly without the code.
import type { ServerResponse } from "node:http";

import {
  createMySubmissionConfirmationCodeReader,
  createMySubmissionStateReader,
  createSubmissionContentsPort,
  createSubmissionTitlesPort,
  type MySubmissionConfirmationCodeReader,
  type MySubmissionStateReader,
  type SubmissionContentsPort,
  type SubmissionTitlesPort,
  type WithActor,
} from "../database/index.ts";
import {
  readStudentSubmission,
  type StudentSubmissionAnswer,
  type TeacherSubmissionAnswer,
} from "../institution/index.ts";

import { reportServerError } from "./error-catalog.ts";
import { sendProblem } from "./problem.ts";
import { requestIdOf } from "./request-id.ts";

/** The code of the reader that answers not_found for anyone not in the course (C-23). */
const NOT_FOUND = "MY_SUBMISSION_STATE_NOT_FOUND";

export type SubmissionConfirmationCodeRefusal =
  "code_unreadable" | "state_unreadable" | "code_missing";

/** ok with null: this submission is not the live one under the session, so no code. */
export type SubmissionConfirmationCode = (
  token: string,
  assignmentId: string,
  submissionId: string,
) => Promise<
  | { readonly ok: true; readonly code: string | null }
  | { readonly ok: false; readonly reason: SubmissionConfirmationCodeRefusal }
>;

/**
 * Whether a state read shows the bound receipt of `submissionId`. The code
 * readers pick the live submission by assignment (and student); a code read
 * between two reads that both show this receipt is this submission's, since
 * a withdrawn submission never becomes live again. Every PDF route reads the
 * receipt, the code, then the receipt again and checks it with this.
 */
export function showsReceiptOf(
  answer: StudentSubmissionAnswer | TeacherSubmissionAnswer,
  submissionId: string,
): boolean {
  return (
    answer.status === 200 &&
    answer.body.state === "potvrdeno" &&
    answer.body.receipt.payload.submissionId === submissionId
  );
}

export function createSubmissionConfirmationCode(
  codes: Pick<MySubmissionConfirmationCodeReader, "read">,
  states: MySubmissionStateReader,
): SubmissionConfirmationCode {
  const live = async (token: string, assignmentId: string, submissionId: string) => {
    const state = await readStudentSubmission(states, token, assignmentId);
    if (state.status === 404) return false;
    if (state.status !== 200) return "state_unreadable" as const;
    return showsReceiptOf(state, submissionId);
  };
  return async (token, assignmentId, submissionId) => {
    const before = await live(token, assignmentId, submissionId);
    if (before !== true) {
      return before === false ? { ok: true, code: null } : { ok: false, reason: before };
    }
    const code = await codes.read(token, assignmentId);
    if (!code.ok) {
      return code.error.code === NOT_FOUND
        ? { ok: true, code: null }
        : { ok: false, reason: "code_unreadable" };
    }
    const after = await live(token, assignmentId, submissionId);
    if (after !== true) {
      return after === false ? { ok: true, code: null } : { ok: false, reason: after };
    }
    // A bound receipt has its code from the same insert; null here is not that.
    if (code.value === null) return { ok: false, reason: "code_missing" };
    return { ok: true, code: code.value };
  };
}

/** TEH-54: the elements of one submission of the caller; null without a stored list, throws on a failed read. */
export type SubmissionElementsReader = SubmissionContentsPort["elementsOf"];
export type SubmissionElements = Awaited<ReturnType<SubmissionElementsReader>>;
/** The titles one submission went in under; null for one from before them, throws on a failed read. */
export type SubmissionTitlesReader = SubmissionTitlesPort["titlesOf"];
export type SubmissionTitles = Awaited<ReturnType<SubmissionTitlesReader>>;

/** What the receipt PDF of a record prints besides the receipt itself. */
export type ReceiptAdditionsDeps = {
  readonly code: SubmissionConfirmationCode;
  readonly elements: SubmissionElementsReader;
  readonly titles: SubmissionTitlesReader;
};

/**
 * The code (or null, no code), the elements (or null, no stored list) and the
 * titles (or null, none stored) for the PDF of a record the portable-record reader found, or null after the 503 is
 * sent: a failed read is reported, as in receipt-pdf.ts. The list and the titles are
 * fixed per submission and read by its id, so they need no second look at the state.
 */
export async function additionsForRecord(
  deps: ReceiptAdditionsDeps,
  token: string,
  submissionId: string,
  receiptPayload: string,
  response: ServerResponse,
  routeId: string,
): Promise<{
  readonly code: string | null;
  readonly elements: SubmissionElements;
  readonly titles: SubmissionTitles;
} | null> {
  // The reader checked the payload as a v2 receipt of this very submission.
  const { assignmentId } = JSON.parse(receiptPayload) as { assignmentId: unknown };
  const read =
    typeof assignmentId === "string"
      ? await deps.code(token, assignmentId, submissionId)
      : ({ ok: false, reason: "code_unreadable" } as const);
  if (read.ok) {
    const elements = await deps.elements(token, assignmentId as string, submissionId);
    const titles = await deps.titles(token, assignmentId as string, submissionId);
    return { code: read.code, elements, titles };
  }
  reportServerError("route", new Error(read.reason), requestIdOf(response), routeId);
  sendProblem(response, 503, "unavailable");
  return null;
}

/** Over main's application withActor, as student.receipt-pdf.get reads both. */
export function createSubmissionConfirmationCodeFor(withActor: WithActor) {
  return createSubmissionConfirmationCode(
    createMySubmissionConfirmationCodeReader(withActor),
    createMySubmissionStateReader(withActor),
  );
}

/** The reads over main's application withActor, for the routes of a record. */
export function createReceiptAdditionsFor(withActor: WithActor): ReceiptAdditionsDeps {
  return {
    code: createSubmissionConfirmationCodeFor(withActor),
    elements: createSubmissionContentsPort(withActor).elementsOf,
    titles: createSubmissionTitlesPort(withActor).titlesOf,
  };
}
